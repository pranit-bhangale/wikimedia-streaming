package com.pranit.wikimedia.model;

/**
 * Normalized Wikipedia Recent Changes event emitted over SSE.
 */
public record WikiEdit(
        long seq,
        String id,
        String wiki,
        String title,
        String type,
        String user,
        String comment,
        boolean bot,
        boolean minor,
        String url,
        long timestamp,
        String deliveryMode,
        long emittedAtEpochMs
) {
}
