package dev.dflippojr.lab;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import tools.jackson.databind.ObjectMapper;

/** The overloaded service of scenarios 7a and 7b (#232): its rule on its own, and runs over real HTTP. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class OverloadTest {

    private static final Scenario.Overload ROOM_FOR_TWO = new Scenario.Overload("ClaimPaid", 5, 2);
    private static final LabProperties PROPS = new LabProperties(null, null, null, 0, 0, null, 0, 0, null, null, 0);

    @Autowired
    ScenarioRunner runner;

    @Autowired
    ObjectMapper json;

    /** A timeline a test moves by hand. */
    private static final class Clock implements RunContext.Gate {
        long now;
        final List<Long> evicted = new ArrayList<>();
        final Map<Long, Runnable> steps = new HashMap<>();

        @Override
        public long now() {
            return now;
        }

        @Override
        public void evict(long send) {
            evicted.add(send);
        }

        @Override
        public void later(long micros, String what, Runnable task) {
            steps.put(now + micros, task);
        }

        @Override
        public boolean hold(long send, long micros) {
            throw new UnsupportedOperationException();
        }

        @Override
        public long delay(long send, long delayMs) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void held(long send) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void processed(long send) {
            throw new UnsupportedOperationException();
        }
    }

    private static List<Object> kinds(Trace trace) {
        return trace.rows().stream().map(row -> row.get("kind")).toList();
    }

    @Test
    void oneRequestTooManyPutsOutTheOthersAndTheServiceStaysDownUntilItHasRestarted() {
        Clock clock = new Clock();
        Trace trace = new Trace();
        ServiceLoad load = new ServiceLoad(ROOM_FOR_TWO, clock, trace, PROPS);
        assertThat(load.arrive(1)).isTrue();
        assertThat(load.arrive(2)).isTrue();
        assertThat(load.arrive(3)).as("no room for a third").isFalse();
        assertThat(clock.evicted).containsExactly(1L, 2L);
        assertThat(load.arrive(4)).as("down").isFalse();
        // 500 ms at a quarter of the engine's speed.
        assertThat(clock.steps).containsOnlyKeys(125_000L);
        clock.now = 125_000;
        clock.steps.get(clock.now).run();
        assertThat(load.arrive(5)).as("back up").isTrue();
        assertThat(clock.evicted).hasSize(2);
        assertThat(kinds(trace)).containsExactly("overloaded", "recovered");
    }

    @Test
    void aRequestThatIsDoneAtThisVeryMomentHasLeft() {
        Clock clock = new Clock();
        ServiceLoad load = new ServiceLoad(ROOM_FOR_TWO, clock, new Trace(), PROPS);
        load.arrive(1);
        load.arrive(2);
        clock.now = load.serviceMicros();
        assertThat(load.serviceMicros()).isEqualTo(20_000);
        assertThat(load.arrive(3)).isTrue();
        assertThat(clock.evicted).isEmpty();
    }

    /** test/overload.test.js reads the same table. */
    @Test
    @SuppressWarnings("unchecked")
    void spreadIsTheEngines() {
        List<Map<String, Number>> rows = json.readValue(Path.of("../test/differential/spread.json").toFile(), List.class);
        assertThat(rows).isNotEmpty();
        for (Map<String, Number> row : rows) {
            assertThat(Scenario.Safeguards.spreadMs(row.get("seed").intValue(), row.get("sender").intValue(),
                    row.get("attempt").intValue(), row.get("backoff").longValue())).as("%s", row).isEqualTo(row.get("wait").longValue());
        }
    }

    private Map<String, Object> crowd(int capacity, Map<String, Object> safeguards) throws InterruptedException {
        return runner.run(Scenario.fromMap(Map.of("id", "crowd",
                "failures", Map.of("overload", Map.of("event", "ClaimPaid", "clients", 12, "capacity", capacity)),
                "safeguards", safeguards)));
    }

    @SuppressWarnings("unchecked")
    private static long count(Map<String, Object> result, String kind) {
        return ((List<Map<String, Object>>) result.get("trace")).stream().filter(row -> kind.equals(row.get("kind"))).count();
    }

    @SuppressWarnings("unchecked")
    private static Object applied(Map<String, Object> result) {
        return ((Map<String, Object>) result.get("record")).get("applied");
    }

    /** Nothing says who is refused: the same crowd gets through when there is room for it, and not with room for one less. */
    @Test
    void theOutcomeTurnsOnTheCapacityAlone() throws Exception {
        Map<String, Object> enough = crowd(12, Map.of("retryLimit", 1));
        assertThat(applied(enough)).isEqualTo(List.of("E1", "E2", "E3"));
        assertThat(count(enough, "served")).isEqualTo(11);
        assertThat(count(enough, "overloaded")).isZero();

        Map<String, Object> tooSmall = crowd(11, Map.of("retryLimit", 1));
        assertThat(applied(tooSmall)).isEqualTo(List.of("E1", "E2"));
        assertThat(count(tooSmall, "served")).isZero();
        assertThat(count(tooSmall, "overloaded")).isEqualTo(1);
    }

    /** The other clients' requests go to claims of their own: the record holds this claim's events only. */
    @Test
    void theJitterSeedIsRecordedOnlyWhenItIsSetAndTheOtherClientsLeaveTheRecordAlone() throws Exception {
        Map<String, Object> spread = crowd(3, Map.of("jitterSeed", 232));
        assertThat(applied(spread)).isEqualTo(List.of("E1", "E2", "E3"));
        assertThat(((Map<?, ?>) spread.get("record")).get("paidCents")).isEqualTo((long) ClaimEvent.AMOUNT_CENTS);
        assertThat(count(spread, "served")).isEqualTo(11);
        assertThat(((Map<?, ?>) spread.get("guards")).get("jitterSeed")).isEqualTo(232);
        assertThat(new Scenario.Safeguards(3, "exponential", false, false, false, true, false).asMap()).doesNotContainKey("jitterSeed");
    }
}
