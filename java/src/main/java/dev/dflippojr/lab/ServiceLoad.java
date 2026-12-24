package dev.dflippojr.lab;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * How much of an overloaded downstream is taken, and whether it is up: {@code failures.overload}, by the rules of
 * engine/overload.js (#232). The service has room for {@code capacity} requests at a time, each of which stays for the
 * service time. One more knocks it over: it refuses that request and every request it was working on, and stays down for
 * the restart time, refusing whatever arrives. Who is refused follows from that alone; nothing here knows the scenario's
 * outcome or which client is the claim's.
 *
 * <p>The clock is the run's timeline ({@link RunContext.Gate#now}), in microseconds, so a slow machine cannot make two
 * requests meet that miss each other in the engine. The requests themselves are real: each is an HTTP request the
 * controller holds open while the service works on it.
 *
 * <p>These methods call the gate, which takes the run's timeline lock, while they hold their own. That cannot deadlock as
 * long as the timeline runs its steps outside its lock, which it does ({@code ScenarioRunner.Delivery#drain}).
 */
final class ServiceLoad {

    private final Scenario.Overload overload;
    private final RunContext.Gate gate;
    private final Trace trace;
    private final long serviceMicros;
    private final long restartMicros;
    /** The requests in the service, each with the time it is done. */
    private final Map<Long, Long> busy = new LinkedHashMap<>();
    private boolean down;
    /** Requests refused since the service went down. */
    private int refused;
    /** Requests of the other clients that got through. */
    private int served;

    ServiceLoad(Scenario.Overload overload, RunContext.Gate gate, Trace trace, LabProperties props) {
        this.overload = overload;
        this.gate = gate;
        this.trace = trace;
        this.serviceMicros = props.scaledMicros(LabProperties.ENGINE_SERVICE_MS);
        this.restartMicros = props.scaledMicros(LabProperties.ENGINE_RESTART_MS);
    }

    long serviceMicros() {
        return serviceMicros;
    }

    /** The outage the scenario starts with: the service is down for the restart time from now. */
    synchronized void outage() {
        goDown("outage", "The service goes down");
    }

    private void goDown(String kind, String note) {
        down = true;
        refused = 0;
        trace.log("downstream", kind, null, "note", note);
        gate.later(restartMicros, "restart of the service", this::recover);
    }

    private synchronized void recover() {
        down = false;
        trace.log("downstream", "recovered", null, "note", "The service is back up, after refusing " + refused + " request" + (refused == 1 ? "" : "s"));
    }

    /** A request has reached the service. True when there is room for it; false when it is refused. */
    synchronized boolean arrive(long send) {
        long now = gate.now();
        busy.values().removeIf(until -> until <= now); // a request that is done at this very moment has left
        if (!down && busy.size() < overload.capacity()) {
            busy.put(send, now + serviceMicros);
            return true;
        }
        if (!down) {
            List<Long> working = List.copyOf(busy.keySet());
            busy.clear();
            goDown("overloaded", (overload.capacity() + 1) + " requests at once, room for " + overload.capacity()
                    + ": the service falls over");
            working.forEach(gate::evict);
        }
        return false;
    }

    synchronized void refused(ClaimEvent event, int attempt) {
        refused++;
        if (event.ofTheClaim()) {
            trace.log("downstream", "refused", event, "attempt", attempt, "note", event.type() + " refused with a 503: the service is down");
        }
    }

    synchronized void servedAnotherClient() {
        served++;
        trace.log("downstream", "served", null, "note", "Another client got through, " + served + " of " + (overload.clients() - 1));
    }
}
