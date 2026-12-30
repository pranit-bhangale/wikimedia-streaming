package com.pranit.wikimedia.controller;

import com.pranit.wikimedia.model.StreamControlResponse;
import com.pranit.wikimedia.model.StreamQuery;
import com.pranit.wikimedia.service.WikiStreamService;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.github.sse.autoconfigure.configuration.StreamingProperties;
import org.github.sse.autoconfigure.web.EmitterOutput;
import org.github.sse.autoconfigure.web.StreamingMvcSupport;
import org.github.sse.core.api.Delivery;
import org.github.sse.core.api.StreamResult;
import org.github.sse.core.api.StreamingFuture;
import org.github.sse.core.engine.StreamRegistry;
import org.github.sse.core.engine.StreamingSession;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.Map;
import java.util.UUID;

/**
 * REST and SSE endpoints exposing live Wikimedia streaming and full session lifecycle controls.
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class WikiStreamController {

    private final WikiStreamService streamService;
    private final StreamRegistry streamRegistry;

    @GetMapping(value = "/api/wiki/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> streamAsync(
            HttpServletRequest httpRequest,
            @RequestParam(defaultValue = "true") boolean autoStart,
            @RequestParam(defaultValue = "enwiki") String wiki,
            @RequestParam(name = "q", defaultValue = "") String query,
            @RequestParam(defaultValue = "true") boolean hideBots,
            @RequestParam(defaultValue = "0") int maxEvents,
            @RequestParam(defaultValue = "0") long delayMs
    ) {
        Delivery mode = StreamingMvcSupport.resolveDelivery(httpRequest, Delivery.BUFFERED);
        validateParams(maxEvents, delayMs);
        String streamId = UUID.randomUUID().toString();
        long timeoutMs = streamService.streamingProperties().forMode(mode).maxDuration().toMillis();
        SseEmitter emitter = new SseEmitter(timeoutMs);
        StreamQuery streamQuery = new StreamQuery(wiki, query, hideBots, maxEvents, delayMs, autoStart);
        StreamingFuture future;
        try {
            future = streamService.startAsync(streamId, mode, streamQuery, emitter);
        } catch (IllegalStateException ex) {
            EmitterOutput.safeComplete(emitter);
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, ex.getMessage(), ex);
        }

        if (!autoStart) {
            log.info("Stream {} created in READY state (autoStart=false)", future.streamId());
        }
        return StreamingMvcSupport.toResponse(streamId, mode, streamService.queueCapacityFor(mode), emitter);
    }

    @GetMapping(value = "/api/wiki/stream-sync", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> streamSync(
            HttpServletRequest httpRequest,
            @RequestParam(defaultValue = "enwiki") String wiki,
            @RequestParam(name = "q", defaultValue = "") String query,
            @RequestParam(defaultValue = "true") boolean hideBots,
            @RequestParam(defaultValue = "10") int maxEvents,
            @RequestParam(defaultValue = "0") long delayMs
    ) {
        Delivery mode = StreamingMvcSupport.resolveDelivery(httpRequest, Delivery.BUFFERED);
        validateParams(maxEvents, delayMs);

        String streamId = UUID.randomUUID().toString();
        long timeoutMs = streamService.streamingProperties().forMode(mode).maxDuration().toMillis();
        SseEmitter emitter = new SseEmitter(timeoutMs);
        StreamQuery streamQuery = new StreamQuery(wiki, query, hideBots, maxEvents, delayMs, true);

        emitter.onCompletion(() -> streamRegistry.end(streamId));
        emitter.onError(ex -> streamRegistry.end(streamId));
        emitter.onTimeout(() -> {
            streamRegistry.end(streamId);
            EmitterOutput.safeComplete(emitter);
        });

        Thread.ofVirtual().name("wiki-sync-http-" + streamId).start(() -> {
            try {
                StreamResult result = streamService.runSync(streamId, mode, streamQuery, emitter);
                log.info(
                        "streamSync completed id={} outcome={} produced={} consumed={} durationMs={}",
                        streamId, result.outcome(), result.produced(), result.consumed(), result.duration().toMillis()
                );
            } catch (IllegalStateException ex) {
                log.warn("streamSync rejected id={}: {}", streamId, ex.getMessage());
                EmitterOutput.safeComplete(emitter);
            }
        });

        return StreamingMvcSupport.toResponse(
                streamId,
                mode,
                streamService.queueCapacityFor(mode),
                emitter
        );
    }

    @PostMapping("/api/streams/{id}/start")
    public ResponseEntity<StreamControlResponse> start(@PathVariable String id) {
        StreamingSession<?, ?> session = requireSession(id);
        boolean changed = session.start();
        return ResponseEntity.ok(toControlResponse(session, "start", changed));
    }

    @PostMapping("/api/streams/{id}/pause")
    public ResponseEntity<StreamControlResponse> pause(@PathVariable String id) {
        StreamingSession<?, ?> session = requireSession(id);
        boolean changed = session.pause();
        return ResponseEntity.ok(toControlResponse(session, "pause", changed));
    }

    @PostMapping("/api/streams/{id}/resume")
    public ResponseEntity<StreamControlResponse> resume(@PathVariable String id) {
        StreamingSession<?, ?> session = requireSession(id);
        boolean changed = session.resume();
        return ResponseEntity.ok(toControlResponse(session, "resume", changed));
    }

    @PostMapping("/api/streams/{id}/end")
    public ResponseEntity<StreamControlResponse> end(@PathVariable String id) {
        StreamingSession<?, ?> session = requireSession(id);
        boolean changed = session.end();
        return ResponseEntity.ok(toControlResponse(session, "end", changed));
    }

    @GetMapping("/api/streams/{id}")
    public ResponseEntity<StreamControlResponse> status(@PathVariable String id) {
        StreamingSession<?, ?> session = requireSession(id);
        return ResponseEntity.ok(toControlResponse(session, "status", true));
    }

    @GetMapping("/api/streams/info")
    public Map<String, Object> info() {
        StreamingProperties props = streamService.streamingProperties();
        return Map.of(
                "activeConnections", streamRegistry.activeCount(),
                "maxConnections", props.maxConnection(),
                "asyncEnabled", props.asyncEnabled(),
                "emitStateEvents", props.events().emitStateEvents(),
                "upstreamUrl", streamService.wikimediaProperties().streamUrl(),
                "strict", Map.of(
                        "queueCapacity", props.strict().queueCapacity(),
                        "heartbeatInterval", props.strict().heartbeatInterval().toString(),
                        "maxDuration", props.strict().maxDuration().toString(),
                        "maxPauseDuration", props.strict().maxPauseDuration().toString()
                ),
                "buffered", Map.of(
                        "queueCapacity", props.buffered().queueCapacity(),
                        "heartbeatInterval", props.buffered().heartbeatInterval().toString(),
                        "maxDuration", props.buffered().maxDuration().toString(),
                        "maxPauseDuration", props.buffered().maxPauseDuration().toString()
                )
        );
    }

    private StreamingSession<?, ?> requireSession(String id) {
        StreamingSession<?, ?> session = streamRegistry.find(id);
        if (session == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "No active stream found for id=" + id);
        }
        return session;
    }

    private static StreamControlResponse toControlResponse(StreamingSession<?, ?> session, String action, boolean changed) {
        return new StreamControlResponse(
                session.streamId(),
                action,
                changed,
                session.state().name(),
                session.produced(),
                session.consumed(),
                session.mode().name(),
                session.queueCapacity()
        );
    }

    private static void validateParams(int maxEvents, long delayMs) {
        if (maxEvents < 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "maxEvents must be >= 0");
        }
        if (delayMs < 0 || delayMs > 10_000) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "delayMs must be between 0 and 10000");
        }
    }
}
