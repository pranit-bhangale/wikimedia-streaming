package com.pranit.wikimedia.model;

/**
 * Query and runtime behavior parameters for a Wikimedia streaming session.
 */
public record StreamQuery(
        String wiki,
        String query,
        boolean hideBots,
        int maxEvents,
        long delayMs,
        boolean autoStart
) {
}
