/*
 * C++-Lastgenerator: pro Thread eine epoll-Schleife mit keep-alive-Verbindungen und festem Sendetakt
 *
 * Wozu:      Werkzeug, um die eigene Anwendung unter definierter Last zu prüfen. Ein Skript mit curl
 *            schafft ein paar hundert Requests pro Sekunde und misst dabei vor allem Prozessstarts.
 *            Hier hält jeder Thread viele nicht-blockierende Verbindungen in einer epoll-Schleife
 *            und sendet in festem Takt, egal wie schnell der Server antwortet. Nur so wird
 *            sichtbar, ab welcher Rate sich Anfragen stauen.
 * Ablauf:    1. Rate fair auf die Threads verteilen; jeder Thread hat eigene Sockets und ein epoll.
 *            2. Im Takt: freie keep-alive-Verbindung nehmen, sonst neue aufbauen, am Limit auslassen.
 *            3. epoll_wait schläft höchstens bis zum nächsten Takt; Events lesen/schreiben Daten.
 *            4. Antwort einlesen, bis sie laut Content-Length vollständig ist; Status und Dauer
 *               als Sample verbuchen; Verbindung wird wieder frei.
 *            5. Alle 100 ms Zeitüberschreitungen prüfen (zählen als Status 0, in Logs „000").
 *            6. Nach der Lastphase: Drain mit Zeitlimit; was dann noch offen ist, zählt als 0.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/worker.cpp, engine/cpp/src/worker.hpp
 * Braucht:   Linux (epoll), g++ 13 mit -std=c++20, pthread. Keine Bibliotheken.
 * Starten:   g++ -std=c++20 -O2 -Wall -Wextra -pthread cpp-epoll-lastgenerator.cpp -o loadgen && ./loadgen
 *            Die Demo startet im selben Prozess einen kleinen HTTP-Server auf 127.0.0.1 und
 *            belastet nur diesen. Der Generator kann nur 127.0.0.1 ansprechen (siehe Config).
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben
 *
 * Gegenüber dem Original weggelassen: Endpunkt-Mix mit Gewichten, Token-Pools, Platzhalter,
 * chunked-Antworten, CSV-Dateien, Strg+C-Behandlung.
 */
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/epoll.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cassert>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

using Clock = std::chrono::steady_clock;  // nicht system_clock: die kann springen (NTP)

struct Config {
    int port = 0;        // Ziel ist immer 127.0.0.1: das Beispiel soll nur Lokales belasten können
    int rate = 200;      // Requests pro Sekunde, über alle Threads zusammen
    int threads = 2;
    int duration_s = 2;
    int drain_s = 2;     // so lange nach der Lastphase noch auf offene Antworten warten
    std::chrono::milliseconds timeout{2000};
};

struct Sample {
    int status;  // 0 = keine (vollständige) Antwort
    long ms;
};

// Alles, was einem Thread allein gehört. main liest erst nach join(): keine Sperren nötig.
struct WorkerResult {
    std::vector<Sample> samples;
    long skipped = 0;  // nicht gesendet, weil das Verbindungslimit erreicht war
    long retried = 0;
    long connections_opened = 0;
};

enum class State { Connecting, Idle, Busy };

struct Conn {
    State state = State::Connecting;
    Clock::time_point started;  // Start des laufenden Requests (bei neuer Verbindung inkl. Aufbau)
    std::string out;            // zu sendender Request
    size_t out_off = 0;         // davon schon gesendet
    std::string in;             // bisher empfangene Antwort
    long served = 0;            // fertige Antworten auf dieser Verbindung
    bool retried = false;
};

class Worker {
public:
    Worker(const Config& cfg, int index, WorkerResult& result) : cfg_(cfg), index_(index), res_(result) {}

    void run() {
        // Rate fair verteilen: 7 req/s auf 2 Threads = 4 + 3. Der Rest geht an die ersten Threads.
        int my_rate = cfg_.rate / cfg_.threads + (index_ < cfg_.rate % cfg_.threads ? 1 : 0);
        if (my_rate < 1) return;

        epfd_ = epoll_create1(EPOLL_CLOEXEC);
        addr_.sin_family = AF_INET;
        addr_.sin_port = htons(static_cast<uint16_t>(cfg_.port));
        addr_.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        request_ = "GET / HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(cfg_.port) +
                   "\r\nAccept: */*\r\nConnection: keep-alive\r\n\r\n";

        // Jede Verbindung ist ein Dateideskriptor, und davon erlaubt das System nur begrenzt viele
        // (ulimit -n, oft 1024). Budget pro Thread ausrechnen, etwas Reserve für stdio & Co.
        rlimit lim{};
        if (getrlimit(RLIMIT_NOFILE, &lim) == 0 && lim.rlim_cur != RLIM_INFINITY) {
            long budget = (static_cast<long>(lim.rlim_cur) - 64) / cfg_.threads;
            max_conns_ = static_cast<int>(std::clamp(budget, 1L, 10000L));
        }

        const auto interval = std::chrono::nanoseconds(1'000'000'000LL / my_rate);
        const auto start = Clock::now();
        const auto send_end = start + std::chrono::seconds(cfg_.duration_s);
        // Threads im Takt versetzt starten, sonst senden alle im selben Augenblick und die
        // Last kommt in Stößen statt gleichmäßig.
        auto next_send = start + interval * index_ / cfg_.threads;
        auto next_timeout_check = start;
        epoll_event events[256];

        // Lastphase
        for (;;) {
            auto now = Clock::now();
            if (now >= send_end) break;

            // `while`, nicht `if`: war der Thread kurz blockiert, holt er die verpassten Takte
            // nach. next_send wird um interval erhöht, nicht auf now gesetzt, sonst sinkt die
            // Rate schleichend unter den Sollwert.
            while (next_send <= now && next_send < send_end) {
                dispatch();
                next_send += interval;
            }
            if (now >= next_timeout_check) {  // nicht bei jedem Durchlauf über alle Verbindungen laufen
                check_timeouts(now);
                next_timeout_check = now + std::chrono::milliseconds(100);
            }

            // Schlafen bis zum nächsten Takt, aber höchstens 100 ms (damit Timeouts geprüft werden)
            // und nie negativ. 0 heißt: nur nachsehen, nicht warten.
            auto wake = std::min(next_send, send_end);
            long wait_ms = std::chrono::duration_cast<std::chrono::milliseconds>(wake - Clock::now()).count();
            int n = epoll_wait(epfd_, events, 256, static_cast<int>(std::clamp(wait_ms, 0L, 100L)));
            if (n > 0) handle_events(events, n);
        }

        // Drain: nichts Neues mehr senden, offene Antworten noch abwarten. Ohne das fehlten in der
        // Auswertung genau die langsamen Antworten, um die es geht.
        const auto drain_end = Clock::now() + std::chrono::seconds(cfg_.drain_s);
        while (has_inflight() && Clock::now() < drain_end) {
            check_timeouts(Clock::now());
            int n = epoll_wait(epfd_, events, 256, 100);
            if (n > 0) handle_events(events, n);
        }

        // Was jetzt noch läuft, wird als 0 gezählt. Erst fds sammeln: close_conn ändert die Map.
        std::vector<int> fds;
        for (auto& [fd, c] : conns_) fds.push_back(fd);
        for (int fd : fds) {
            if (conns_[fd].state != State::Idle) record(0, conns_[fd].started);
            close_conn(fd);
        }
        close(epfd_);
    }

private:
    void record(int status, Clock::time_point started) {
        long ms = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - started).count();
        res_.samples.push_back({status, ms});
    }

    void set_events(int fd, uint32_t ev) {
        epoll_event e{};
        e.events = ev;
        e.data.fd = fd;
        epoll_ctl(epfd_, EPOLL_CTL_MOD, fd, &e);
    }

    void close_conn(int fd) {
        epoll_ctl(epfd_, EPOLL_CTL_DEL, fd, nullptr);
        close(fd);
        conns_.erase(fd);
    }

    // Ein Sendetakt: freie Verbindung nehmen, sonst neue aufbauen, am Limit auslassen.
    void dispatch() {
        while (!idle_.empty()) {
            int fd = idle_.back();
            idle_.pop_back();
            // Die Liste kann veraltete Einträge enthalten (Verbindung inzwischen geschlossen,
            // fd-Nummer vielleicht schon neu vergeben). Deshalb den Zustand prüfen.
            auto it = conns_.find(fd);
            if (it != conns_.end() && it->second.state == State::Idle) {
                it->second.started = Clock::now();  // auf bestehender Verbindung beginnt die Messung jetzt
                start_request(fd, request_);
                return;
            }
        }
        if (static_cast<int>(conns_.size()) >= max_conns_) {
            // Auslassen UND mitzählen. Stilles Auslassen würde eine niedrigere Rate vortäuschen.
            res_.skipped++;
            return;
        }
        open_conn(Clock::now(), false);
    }

    // Neue Verbindung. Der Request geht raus, sobald connect fertig ist (dann meldet epoll EPOLLOUT).
    void open_conn(Clock::time_point started, bool retried) {
        int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        if (fd < 0) { record(0, started); return; }
        int one = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));  // kleine Requests sofort senden

        // Nicht-blockierendes connect kehrt sofort mit EINPROGRESS zurück.
        int rc = connect(fd, reinterpret_cast<sockaddr*>(&addr_), sizeof(addr_));
        if (rc < 0 && errno != EINPROGRESS) { close(fd); record(0, started); return; }

        Conn& c = conns_[fd];
        c = Conn{};
        c.started = started;
        c.retried = retried;
        c.out = request_;
        res_.connections_opened++;
        epoll_event e{};
        e.events = EPOLLOUT;
        e.data.fd = fd;
        epoll_ctl(epfd_, EPOLL_CTL_ADD, fd, &e);
    }

    void start_request(int fd, const std::string& req) {
        Conn& c = conns_[fd];
        c.state = State::Busy;
        c.out = req;
        c.out_off = 0;
        c.in.clear();
        flush_out(fd);
    }

    // Sendet den Rest von c.out. Ist der Sendepuffer voll (EAGAIN), auf EPOLLOUT warten.
    void flush_out(int fd) {
        Conn& c = conns_[fd];
        while (c.out_off < c.out.size()) {
            // MSG_NOSIGNAL: sonst beendet SIGPIPE den ganzen Prozess, wenn die Gegenseite zu ist.
            ssize_t n = send(fd, c.out.data() + c.out_off, c.out.size() - c.out_off, MSG_NOSIGNAL);
            if (n > 0) c.out_off += static_cast<size_t>(n);
            else if (n < 0 && errno == EINTR) continue;
            else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) { set_events(fd, EPOLLIN | EPOLLOUT); return; }
            else { conn_broken(fd); return; }
        }
        // Fertig gesendet: EPOLLOUT abmelden. Bliebe es angemeldet, meldete epoll den Socket
        // ständig als schreibbar und die Schleife liefe mit 100 % CPU.
        set_events(fd, EPOLLIN);
    }

    // Verbindung ist tot (EOF, Reset, Sendefehler).
    void conn_broken(int fd) {
        Conn& c = conns_[fd];
        if (c.state == State::Idle) { close_conn(fd); return; }
        // Server schließen unbenutzte keep-alive-Verbindungen nach einer Weile. Trifft unser
        // Request genau so eine (schon Antworten geliefert, von der aktuellen kein Byte), ist das
        // kein Fehler des Servers: einmal auf neuer Verbindung wiederholen. Die Messung läuft
        // weiter ab dem ursprünglichen Start.
        bool retry = c.served > 0 && c.in.empty() && !c.retried;
        Clock::time_point started = c.started;
        close_conn(fd);
        if (retry) { res_.retried++; open_conn(started, true); }
        else record(0, started);
    }

    void on_connected(int fd) {
        int err = 0;
        socklen_t len = sizeof(err);
        // EPOLLOUT nach connect heißt nur „fertig", nicht „erfolgreich". Das Ergebnis steht in SO_ERROR.
        getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len);
        if (err != 0) { conn_broken(fd); return; }
        start_request(fd, conns_[fd].out);
    }

    void handle_events(epoll_event* events, int n) {
        for (int i = 0; i < n; i++) {
            int fd = events[i].data.fd;
            uint32_t ev = events[i].events;
            // Ein früheres Event derselben Runde kann die Verbindung schon geschlossen haben.
            auto it = conns_.find(fd);
            if (it == conns_.end()) continue;

            if (it->second.state == State::Connecting) { on_connected(fd); continue; }
            if (ev & (EPOLLIN | EPOLLERR | EPOLLHUP)) handle_response(fd);

            it = conns_.find(fd);  // handle_response kann sie geschlossen haben
            if (it != conns_.end() && it->second.state == State::Busy && (ev & EPOLLOUT) &&
                it->second.out_off < it->second.out.size()) {
                flush_out(fd);
            }
        }
    }

    // 1 = Antwort vollständig, 0 = noch nicht, -1 = unbrauchbar.
    static int parse_response(const std::string& in, bool eof, int& status, bool& keep_alive) {
        size_t head_end = in.find("\r\n\r\n");
        if (head_end == std::string::npos) return in.size() > 64 * 1024 ? -1 : 0;
        if (in.compare(0, 5, "HTTP/") != 0) return -1;
        size_t sp = in.find(' ');
        if (sp == std::string::npos || sp + 4 > head_end) return -1;
        status = std::atoi(in.c_str() + sp + 1);

        std::string head = in.substr(0, head_end);
        for (char& ch : head) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        keep_alive = head.find("connection: close") == std::string::npos;
        if (status == 204 || status == 304) return 1;  // haben nie einen Body

        // Eine Antwort kommt in beliebig vielen Stücken an. „recv hat etwas geliefert" heißt nicht
        // „Antwort ist da": erst die Längenangabe sagt, wann sie vollständig ist.
        size_t cl = head.find("content-length:");
        if (cl != std::string::npos) {
            size_t length = std::strtoul(head.c_str() + cl + 15, nullptr, 10);
            return in.size() >= head_end + 4 + length ? 1 : 0;
        }
        // Ohne Längenangabe reicht der Body bis zum Verbindungsende. (Transfer-Encoding: chunked
        // müsste hier zusätzlich ausgewertet werden; das Original tut das.)
        keep_alive = false;
        return eof ? 1 : 0;
    }

    void handle_response(int fd) {
        Conn& c = conns_[fd];
        char buf[16384];
        bool eof = false;
        // Lesen, bis nichts mehr da ist (EAGAIN).
        for (;;) {
            ssize_t n = recv(fd, buf, sizeof(buf), 0);
            if (n > 0) c.in.append(buf, static_cast<size_t>(n));
            else if (n == 0) { eof = true; break; }
            else if (errno == EINTR) continue;
            else if (errno == EAGAIN || errno == EWOULDBLOCK) break;
            else { conn_broken(fd); return; }
        }

        // Freie Verbindung meldet sich: der Server hat sie geschlossen (oder schickt Unerwartetes).
        if (c.state == State::Idle) {
            if (eof || !c.in.empty()) close_conn(fd);
            return;
        }

        int status = 0;
        bool keep_alive = true;
        int r = parse_response(c.in, eof, status, keep_alive);
        if (r == 1) {
            record(status, c.started);
            c.served++;
            c.retried = false;
            c.in.clear();
            if (keep_alive && !eof) { c.state = State::Idle; idle_.push_back(fd); }
            else close_conn(fd);
            return;
        }
        if (r < 0 || eof) conn_broken(fd);
    }

    void check_timeouts(Clock::time_point now) {
        std::vector<int> expired;
        for (auto& [fd, c] : conns_) {
            if (c.state != State::Idle && now - c.started > cfg_.timeout) expired.push_back(fd);
        }
        for (int fd : expired) {
            record(0, conns_[fd].started);
            close_conn(fd);  // nicht wiederverwenden: die späte Antwort käme sonst beim nächsten Request an
        }
    }

    bool has_inflight() const {
        for (auto& [fd, c] : conns_) {
            if (c.state != State::Idle) return true;
        }
        return false;
    }

    const Config& cfg_;
    int index_;
    WorkerResult& res_;
    int epfd_ = -1;
    sockaddr_in addr_{};
    std::string request_;
    std::unordered_map<int, Conn> conns_;
    std::vector<int> idle_;
    int max_conns_ = 10000;
};

// ---------------------------------------------------------------- Demo-Server
// Bewusst simpel (ein Thread pro Verbindung, blockierend). Antwortet nach 5 ms mit 200 und
// schließt jede Verbindung nach 20 Antworten ohne Ankündigung, so wie ein Server mit
// keep-alive-Limit. Der Generator bemerkt das meist schon an der freien Verbindung (EOF im Zustand
// Idle) und baut beim nächsten Takt eine neue auf. Nur wenn ein Request genau in die Lücke fällt,
// greift die Wiederholung in conn_broken (in der Ausgabe: retried).
static int start_demo_server(int& port) {
    int lfd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;  // freien Port vom System nehmen
    if (bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || listen(lfd, 512) != 0) return -1;
    socklen_t len = sizeof(addr);
    getsockname(lfd, reinterpret_cast<sockaddr*>(&addr), &len);
    port = ntohs(addr.sin_port);

    std::thread([lfd] {
        for (;;) {
            int fd = accept(lfd, nullptr, nullptr);
            if (fd < 0) return;
            std::thread([fd] {
                std::string in;
                char buf[4096];
                for (int served = 0; served < 20;) {
                    ssize_t n = recv(fd, buf, sizeof(buf), 0);
                    if (n <= 0) break;
                    in.append(buf, static_cast<size_t>(n));
                    size_t end;
                    while ((end = in.find("\r\n\r\n")) != std::string::npos && served < 20) {
                        in.erase(0, end + 4);
                        std::this_thread::sleep_for(std::chrono::milliseconds(5));
                        static const char resp[] = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok";
                        if (send(fd, resp, sizeof(resp) - 1, MSG_NOSIGNAL) < 0) break;
                        served++;
                    }
                }
                close(fd);
            }).detach();
        }
    }).detach();
    return lfd;
}

static long percentile(std::vector<long> v, double p) {
    if (v.empty()) return 0;
    std::sort(v.begin(), v.end());
    return v[std::min(v.size() - 1, static_cast<size_t>(v.size() * p))];
}

int main() {
    Config cfg;
    int lfd = start_demo_server(cfg.port);
    if (lfd < 0) { std::perror("demo server"); return 1; }

    // Jeder Thread bekommt sein eigenes Ergebnisobjekt; zusammengeführt wird erst nach join().
    std::vector<WorkerResult> results(cfg.threads);
    std::vector<std::thread> threads;
    for (int i = 0; i < cfg.threads; i++) {
        threads.emplace_back([&cfg, &results, i] { Worker(cfg, i, results[i]).run(); });
    }
    for (auto& th : threads) th.join();

    long total = 0, ok = 0, failed = 0, skipped = 0, retried = 0, opened = 0;
    std::vector<long> durations;
    for (auto& r : results) {
        for (auto& s : r.samples) {
            total++;
            if (s.status == 200) { ok++; durations.push_back(s.ms); }
            else failed++;
        }
        skipped += r.skipped;
        retried += r.retried;
        opened += r.connections_opened;
    }
    std::printf("requests %ld  ok %ld  failed %ld  skipped %ld  retried %ld  connections %ld  p50 %ld ms  p95 %ld ms\n",
                total, ok, failed, skipped, retried, opened, percentile(durations, 0.50), percentile(durations, 0.95));

    long expected = static_cast<long>(cfg.rate) * cfg.duration_s;
    assert(total >= expected - cfg.threads && total <= expected);  // fester Takt: Anzahl steht vorher fest
    assert(failed == 0 && skipped == 0);
    assert(opened < total / 4);  // Verbindungen werden wiederverwendet, nicht pro Request neu gebaut
    assert(percentile(durations, 0.95) < 200);
    close(lfd);
    std::puts("ok");
    return 0;
}
