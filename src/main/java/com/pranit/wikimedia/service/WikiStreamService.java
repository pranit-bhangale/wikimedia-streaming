package com.pranit.wikimedia.service;

import com.pranit.wikimedia.config.WikimediaProperties;
import com.pranit.wikimedia.model.StreamQuery;
import com.pranit.wikimedia.model.WikiEdit;
import com.pranit.wikimedia.source.WikimediaEventSource;
import org.github.sse.autoconfigure.configuration.StreamingProperties;
import org.github.sse.autoconfigure.web.EmitterOutput;
import org.github.sse.core.api.Delivery;
import org.github.sse.core.api.StreamRequest;
import org.github.sse.core.api.StreamResult;
import org.github.sse.core.api.Streamer;
import org.github.sse.core.api.StreamingFuture;
import org.github.sse.logging.annotation.Streaming;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.InputStream;
import java.net.http.HttpClient;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Coordinates live Wikimedia SSE streams using the SDK's fluent {@link Streamer} API.
 */
@Service
public class WikiStreamService {

    private final Streamer streamer;
    private final StreamingProperties streamingProperties;
    private final WikimediaProperties wikimediaProperties;
    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;

    public WikiStreamService(
            Streamer streamer,
            StreamingProperties streamingProperties,
            WikimediaProperties wikimediaProperties,
            ObjectMapper objectMapper
    ) {
        this.streamer = streamer;
        this.streamingProperties = streamingProperties;
        this.wikimediaProperties = wikimediaProperties;
        this.objectMapper = objectMapper;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(wikimediaProperties.connectTimeout())
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    @Streaming(value = "wikimedia-async", items = true)
    public StreamingFuture startAsync(String streamId, Delivery mode, StreamQuery query, SseEmitter emitter) {
        AtomicReference<InputStream> upstreamRef = new AtomicReference<>();
        StreamRequest<WikiEdit, SseEmitter.SseEventBuilder> request = StreamRequest.builder(
                        () -> WikimediaEventSource.open(httpClient, objectMapper, wikimediaProperties, query, mode, upstreamRef),
                        edit -> SseEmitter.event()
                                .id(String.valueOf(edit.seq()))
                                .name("wiki-edit")
                                .data(edit),
                        EmitterOutput.builder(emitter)
                                .events(streamingProperties.events())
                                .build()
                )
                .streamId(streamId)
                .autoStart(query.autoStart())
                .onCancel(() -> closeQuietly(upstreamRef))
                .build();

        StreamingFuture future = streamer.streamAsync(mode).stream(request);
        emitter.onCompletion(future::end);
        emitter.onError(ex -> future.end());
        emitter.onTimeout(() -> {
            future.end();
            EmitterOutput.safeComplete(emitter);
        });
        return future;
    }

    @Streaming(value = "wikimedia-sync", items = true)
    public StreamResult runSync(String streamId, Delivery mode, StreamQuery query, SseEmitter emitter) {
        AtomicReference<InputStream> upstreamRef = new AtomicReference<>();
        StreamRequest<WikiEdit, SseEmitter.SseEventBuilder> request = StreamRequest.builder(
                        () -> WikimediaEventSource.open(httpClient, objectMapper, wikimediaProperties, query, mode, upstreamRef),
                        edit -> SseEmitter.event()
                                .id(String.valueOf(edit.seq()))
                                .name("wiki-edit")
                                .data(edit),
                        EmitterOutput.builder(emitter)
                                .events(streamingProperties.events())
                                .build()
                )
                .streamId(streamId)
                .onCancel(() -> closeQuietly(upstreamRef))
                .build();

        return streamer.streamSync(mode).stream(request);
    }

    public int queueCapacityFor(Delivery mode) {
        return streamingProperties.forMode(mode).queueCapacity();
    }

    public StreamingProperties streamingProperties() {
        return streamingProperties;
    }

    public WikimediaProperties wikimediaProperties() {
        return wikimediaProperties;
    }

    private static void closeQuietly(AtomicReference<InputStream> ref) {
        InputStream stream = ref.getAndSet(null);
        if (stream != null) {
            try {
                stream.close();
            } catch (IOException ignored) {
                // Best-effort close to unblock the producer thread.
            }
        }
    }
}
