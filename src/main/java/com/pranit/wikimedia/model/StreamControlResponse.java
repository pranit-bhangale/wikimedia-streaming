package com.pranit.wikimedia.model;

/**
 * Response payload returned by stream lifecycle control endpoints.
 */
public record StreamControlResponse(
        String streamId,
        String action,
        boolean changed,
        String state,
        long produced,
        long consumed,
        String mode,
        int queueCapacity
) {
}
