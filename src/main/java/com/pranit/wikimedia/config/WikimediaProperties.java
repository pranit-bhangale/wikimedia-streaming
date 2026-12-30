package com.pranit.wikimedia.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

import java.time.Duration;

/**
 * Configuration properties for the live Wikimedia Recent Changes SSE upstream.
 */
@ConfigurationProperties("wikimedia")
public record WikimediaProperties(
        @DefaultValue("https://stream.wikimedia.org/v2/stream/recentchange") String streamUrl,
        @DefaultValue("wikimedia-streaming-sdk-demo/1.0") String userAgent,
        @DefaultValue("10s") Duration connectTimeout
) {
}
