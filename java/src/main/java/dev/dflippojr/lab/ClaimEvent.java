package dev.dflippojr.lab;

import java.util.List;
import java.util.Map;

/** One synthetic claim event. {@code payload} is what goes over the wire and may break the contract. */
public record ClaimEvent(String eventId, String type, int seq, String claimId, String status, Map<String, Object> payload) {

    public static final String CLAIM_ID = "C-1001";
    public static final int AMOUNT_CENTS = 12_000;

    public static List<ClaimEvent> sequence() {
        return List.of(
                new ClaimEvent("E1", "ClaimSubmitted", 1, CLAIM_ID, "Submitted", Map.of()),
                new ClaimEvent("E2", "ClaimAccepted", 2, CLAIM_ID, "Accepted", Map.of()),
                new ClaimEvent("E3", "ClaimPaid", 3, CLAIM_ID, "Paid", Map.of("paidAmount", AMOUNT_CENTS)));
    }

    /**
     * The message of another client of the service, about a claim of its own. {@code number} counts those clients from 1;
     * its {@code seq} comes after the claim's own events, so every sender in a run has its own (engine/overload.js).
     */
    public ClaimEvent fromOtherClient(int number) {
        return new ClaimEvent("O" + number, type, sequence().size() + number, "C-" + (2000 + number), status, payload);
    }

    /** Whether this is an event of the claim the run is about, not another client's. */
    public boolean ofTheClaim() {
        return CLAIM_ID.equals(claimId);
    }

    public ClaimEvent withPayload(Map<String, Object> newPayload) {
        return new ClaimEvent(eventId, type, seq, claimId, status, newPayload);
    }
}
