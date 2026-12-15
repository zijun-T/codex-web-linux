package com.zijun.codexmobile;

import android.content.Context;
import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Small HTTP/JSON + SSE client for the codex-web /m/api endpoints. Uses only
 * the platform HttpURLConnection (no third-party libraries) and keeps the
 * session cookie per origin.
 */
final class ApiClient {
    static final class ApiException extends Exception {
        final int status;
        final String code;

        ApiException(int status, String code, String message) {
            super(message == null || message.isEmpty() ? code : message);
            this.status = status;
            this.code = code == null ? "" : code;
        }

        boolean unauthorized() {
            return status == 401;
        }
    }

    interface StreamListener {
        void onOpen();

        void onEvent(String event, String id, JSONObject data);

        void onError(ApiException error, boolean willRetry);
    }

    interface StreamHandle {
        void close();
    }

    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final int SSE_READ_TIMEOUT_MS = 45000;

    private final String baseUrl;
    private final CookieStore cookies;

    ApiClient(Context context, String baseUrl) {
        String base = baseUrl == null ? "" : baseUrl.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        this.baseUrl = base;
        this.cookies = new CookieStore(context);
    }

    String baseUrl() {
        return baseUrl;
    }

    JSONObject getJson(String path) throws ApiException {
        return request("GET", path, null);
    }

    JSONObject postJson(String path, JSONObject body) throws ApiException {
        return request("POST", path, body);
    }

    JSONObject login(String password) throws ApiException {
        JSONObject body = new JSONObject();
        try {
            body.put("password", password);
        } catch (JSONException ignored) {
            // only string values are put
        }
        return request("POST", "/api/login", body);
    }

    void logout() throws ApiException {
        try {
            request("POST", "/api/logout", new JSONObject());
        } finally {
            cookies.clear(baseUrl);
        }
    }

    private JSONObject request(String method, String path, JSONObject body) throws ApiException {
        HttpURLConnection conn = null;
        try {
            byte[] payload = body == null ? null : body.toString().getBytes(StandardCharsets.UTF_8);
            conn = open(method, path, payload, READ_TIMEOUT_MS, false);
            int status = conn.getResponseCode();
            cookies.storeFromHeaders(baseUrl, conn.getHeaderFields());
            String text = readBody(conn, status);
            if (status == 401) {
                throw new ApiException(401, "unauthorized", "Unauthorized");
            }
            if (status < 200 || status >= 300) {
                String code = "http_" + status;
                String message = text;
                try {
                    JSONObject error = new JSONObject(text);
                    code = error.optString("error", code);
                    message = error.optString("message", error.optString("error", text));
                } catch (JSONException ignored) {
                    // plain error body
                }
                throw new ApiException(status, code, message);
            }
            if (text.isEmpty()) {
                return new JSONObject();
            }
            try {
                return new JSONObject(text);
            } catch (JSONException e) {
                throw new ApiException(502, "invalid_response", "服务器返回了无法解析的数据");
            }
        } catch (ApiException e) {
            throw e;
        } catch (SocketTimeoutException e) {
            throw new ApiException(0, "timeout", "连接超时");
        } catch (IOException e) {
            throw new ApiException(0, "network_error",
                    e.getMessage() == null ? "无法连接到服务器" : e.getMessage());
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    /**
     * Opens an SSE stream for a thread and reconnects automatically until the
     * returned handle is closed. Callbacks run on the stream's background
     * thread; callers must marshal to the UI thread themselves.
     */
    StreamHandle streamEvents(String threadId, final StreamListener listener) {
        final AtomicBoolean closed = new AtomicBoolean(false);
        final AtomicReference<HttpURLConnection> connectionRef = new AtomicReference<>();
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                String lastEventId = null;
                long backoff = 1000L;
                while (!closed.get()) {
                    HttpURLConnection conn = null;
                    boolean unauthorized = false;
                    try {
                        conn = open("GET",
                                "/m/api/threads/" + Uri.encode(threadId) + "/events",
                                null, SSE_READ_TIMEOUT_MS, true);
                        if (lastEventId != null) {
                            conn.setRequestProperty("Last-Event-ID", lastEventId);
                        }
                        connectionRef.set(conn);
                        int status = conn.getResponseCode();
                        cookies.storeFromHeaders(baseUrl, conn.getHeaderFields());
                        if (status != 200) {
                            String text = readBody(conn, status);
                            String code = "http_" + status;
                            try {
                                code = new JSONObject(text).optString("error", code);
                            } catch (JSONException ignored) {
                                // plain error body
                            }
                            ApiException error = new ApiException(status, code, text);
                            unauthorized = status == 401;
                            listener.onError(error, !unauthorized);
                            if (unauthorized) {
                                return;
                            }
                        } else {
                            listener.onOpen();
                            backoff = 1000L;
                            String event = "message";
                            String id = null;
                            StringBuilder data = new StringBuilder();
                            try (BufferedReader reader = new BufferedReader(
                                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                                String line;
                                while (!closed.get() && (line = reader.readLine()) != null) {
                                    if (line.isEmpty()) {
                                        if (data.length() > 0) {
                                            JSONObject json = new JSONObject();
                                            try {
                                                json = new JSONObject(data.toString());
                                            } catch (JSONException ignored) {
                                                // keep an empty object
                                            }
                                            if (id != null) {
                                                lastEventId = id;
                                            }
                                            listener.onEvent(event, id, json);
                                        }
                                        event = "message";
                                        id = null;
                                        data.setLength(0);
                                        continue;
                                    }
                                    if (line.startsWith(":")) {
                                        continue;
                                    }
                                    if (line.startsWith("event:")) {
                                        event = line.substring(6).trim();
                                    } else if (line.startsWith("id:")) {
                                        id = line.substring(3).trim();
                                    } else if (line.startsWith("data:")) {
                                        String part = line.substring(5);
                                        if (part.startsWith(" ")) {
                                            part = part.substring(1);
                                        }
                                        if (data.length() > 0) {
                                            data.append('\n');
                                        }
                                        data.append(part);
                                    }
                                }
                            }
                            if (!closed.get()) {
                                listener.onError(
                                        new ApiException(0, "stream_closed", "连接已断开"), true);
                            }
                        }
                    } catch (IOException e) {
                        if (!closed.get()) {
                            listener.onError(new ApiException(0, "network_error",
                                    e.getMessage() == null ? "连接已断开" : e.getMessage()), true);
                        }
                    } finally {
                        if (conn != null) {
                            conn.disconnect();
                        }
                    }
                    if (closed.get()) {
                        break;
                    }
                    try {
                        Thread.sleep(backoff);
                    } catch (InterruptedException e) {
                        break;
                    }
                    backoff = Math.min(backoff * 2, 10000L);
                }
            }
        }, "codex-sse");
        thread.setDaemon(true);
        thread.start();
        return new StreamHandle() {
            @Override
            public void close() {
                closed.set(true);
                HttpURLConnection conn = connectionRef.get();
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (RuntimeException ignored) {
                        // nothing else to do
                    }
                }
            }
        };
    }

    private HttpURLConnection open(String method, String path, byte[] payload,
                                   int readTimeoutMs, boolean stream) throws IOException {
        URL url = new URL(baseUrl + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
        conn.setReadTimeout(readTimeoutMs);
        conn.setInstanceFollowRedirects(false);
        conn.setUseCaches(false);
        conn.setRequestProperty("Accept", stream ? "text/event-stream" : "application/json");
        conn.setRequestProperty("Cache-Control", "no-store");
        conn.setRequestProperty("User-Agent", "CodexMobile/1.2");
        String cookie = cookies.get(baseUrl);
        if (cookie != null && !cookie.isEmpty()) {
            conn.setRequestProperty("Cookie", cookie);
        }
        if (payload != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream out = conn.getOutputStream()) {
                out.write(payload);
            }
        }
        return conn;
    }

    private static String readBody(HttpURLConnection conn, int status) throws IOException {
        InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        if (in == null) {
            return "";
        }
        try (InputStream stream = in; ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            int read;
            while ((read = stream.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
            }
            return new String(buffer.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
