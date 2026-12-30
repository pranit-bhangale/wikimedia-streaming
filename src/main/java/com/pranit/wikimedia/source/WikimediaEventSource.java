package com.pranit.wikimedia.source;

import com.pranit.wikimedia.config.WikimediaProperties;
import com.pranit.wikimedia.model.StreamQuery;
import com.pranit.wikimedia.model.WikiEdit;
import io.spring.streamsource.AbstractSource;
import org.github.sse.core.api.Delivery;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Lazy {@link io.spring.streamsource.Source} streaming live events from Wikimedia Recent Changes SSE
 * with no fallback data.
 */
public final class WikimediaEventSource extends AbstractSource<WikiEdit> {

    private final BufferedReader reader;
    private final InputStream bodyStream;
    private final AtomicReference<InputStream> streamRef;
    private final ObjectMapper objectMapper;
    private final StreamQuery query;
    private final Delivery delivery;
    private final String normalizedWiki;
    private final String normalizedSearch;
    private long seq;

    private WikimediaEventSource(
            InputStream bodyStream,
            AtomicReference<InputStream> streamRef,
            ObjectMapper objectMapper,
            StreamQuery query,
            Delivery delivery
    ) {
        this.bodyStream = bodyStream;
        this.streamRef = streamRef;
        this.reader = new BufferedReader(new InputStreamReader(bodyStream, StandardCharsets.UTF_8));
        this.objectMapper = objectMapper;
        this.query = query;
        this.delivery = delivery;
        this.normalizedWiki = normalize(query.wiki());
        this.normalizedSearch = normalize(query.query());
    }

    public static WikimediaEventSource open(
            HttpClient httpClient,
            ObjectMapper objectMapper,
            WikimediaProperties properties,
            StreamQuery query,
            Delivery delivery,
            AtomicReference<InputStream> streamRef
    ) throws IOException, InterruptedException {
        HttpRequest request = HttpRequest.newBuilder(URI.create(properties.streamUrl()))
                .header("Accept", "text/event-stream")
                .header("User-Agent", properties.userAgent())
                .header("Cache-Control", "no-cache")
                .GET()
                .build();

        HttpResponse<InputStream> response = httpClient.send(request, HttpResponse.BodyHandlers.ofInputStream());
        if (response.statusCode() != 200) {
            try (InputStream errStream = response.body()) {
                errStream.readAllBytes();
            } catch (IOException ignored) {
                // Best-effort drain before failing.
            }
            throw new IOException("Wikimedia SSE upstream returned HTTP " + response.statusCode());
        }
        InputStream body = response.body();
        streamRef.set(body);
        return new WikimediaEventSource(body, streamRef, objectMapper, query, delivery);
    }

    @Override
    protected @Nullable WikiEdit receiveItem() throws IOException {
        if (query.maxEvents() > 0 && seq >= query.maxEvents()) {
            return null;
        }

        String line;
        while ((line = reader.readLine()) != null) {
            if (!line.startsWith("data:")) {
                continue;
            }
            String payload = line.substring(5).trim();
            if (payload.isEmpty()) {
                continue;
            }
            WikiEdit candidate = parseAndFilter(payload);
            if (candidate == null) {
                continue;
            }
            if (query.delayMs() > 0) {
                try {
                    Thread.sleep(query.delayMs());
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    return null;
                }
            }
            return candidate;
        }
        return null;
    }

    private @Nullable WikiEdit parseAndFilter(String json) {
        JsonNode node;
        try {
            node = objectMapper.readTree(json);
        } catch (RuntimeException ignored) {
            return null;
        }

        boolean bot = node.path("bot").asBoolean(false);
        if (query.hideBots() && bot) {
            return null;
        }

        String wiki = node.path("wiki").asString("");
        if (!normalizedWiki.isEmpty() && !normalizedWiki.equals("all")
                && !wiki.toLowerCase(Locale.ROOT).equals(normalizedWiki)) {
            return null;
        }

        String title = node.path("title").asString("");
        String type = node.path("type").asString("");
        String user = node.path("user").asString("");
        String comment = node.path("comment").asString("");

        if (!normalizedSearch.isEmpty()) {
            String haystack = (title + " " + comment + " " + user + " " + wiki + " " + type).toLowerCase(Locale.ROOT);
            if (!haystack.contains(normalizedSearch)) {
                return null;
            }
        }

        String id = node.path("meta").path("id").asString(node.path("id").asString(""));
        boolean minor = node.path("minor").asBoolean(false);
        String url = node.path("title_url").asString(node.path("meta").path("uri").asString(""));
        long timestamp = node.path("timestamp").asLong(System.currentTimeMillis() / 1000L);

        long nextSeq = ++seq;
        return new WikiEdit(
                nextSeq,
                id,
                wiki,
                title,
                type,
                user,
                comment,
                bot,
                minor,
                url,
                timestamp,
                delivery.name(),
                System.currentTimeMillis()
        );
    }

    @Override
    protected void handleClose(@Nullable Throwable failure) throws IOException {
        streamRef.compareAndSet(bodyStream, null);
        try {
            reader.close();
        } finally {
            bodyStream.close();
        }
    }

    private static String normalize(@Nullable String value) {
        return value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
    }
}
