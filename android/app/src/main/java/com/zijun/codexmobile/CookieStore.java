package com.zijun.codexmobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Cookie storage for the API session. Cookies are kept per origin (scheme +
 * authority), so different channel servers never share a session. Only the
 * cookie pairs are stored; passwords are never saved.
 */
final class CookieStore {
    private static final String PREFS_NAME = "codex_mobile_cookies";

    private final SharedPreferences prefs;

    CookieStore(Context context) {
        this.prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    String get(String baseUrl) {
        return prefs.getString(key(baseUrl), "");
    }

    void storeFromHeaders(String baseUrl, Map<String, List<String>> headers) {
        if (headers == null) {
            return;
        }
        Map<String, String> jar = parse(get(baseUrl));
        boolean changed = false;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            String name = entry.getKey();
            if (name == null || !name.equalsIgnoreCase("Set-Cookie")) {
                continue;
            }
            List<String> values = entry.getValue();
            if (values == null) {
                continue;
            }
            for (String value : values) {
                if (value == null) {
                    continue;
                }
                String pair = value.split(";", 2)[0].trim();
                int eq = pair.indexOf('=');
                if (eq <= 0) {
                    continue;
                }
                String cookieName = pair.substring(0, eq).trim();
                String cookieValue = pair.substring(eq + 1).trim();
                if (cookieName.isEmpty()) {
                    continue;
                }
                if (cookieValue.isEmpty()) {
                    jar.remove(cookieName);
                } else {
                    jar.put(cookieName, cookieValue);
                }
                changed = true;
            }
        }
        if (!changed) {
            return;
        }
        StringBuilder out = new StringBuilder();
        for (Map.Entry<String, String> entry : jar.entrySet()) {
            if (out.length() > 0) {
                out.append("; ");
            }
            out.append(entry.getKey()).append('=').append(entry.getValue());
        }
        prefs.edit().putString(key(baseUrl), out.toString()).apply();
    }

    void clear(String baseUrl) {
        prefs.edit().remove(key(baseUrl)).apply();
    }

    private static Map<String, String> parse(String raw) {
        Map<String, String> jar = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) {
            return jar;
        }
        for (String part : raw.split(";")) {
            int eq = part.indexOf('=');
            if (eq <= 0) {
                continue;
            }
            jar.put(part.substring(0, eq).trim(), part.substring(eq + 1).trim());
        }
        return jar;
    }

    private static String key(String baseUrl) {
        try {
            Uri uri = Uri.parse(baseUrl);
            String scheme = uri.getScheme();
            String authority = uri.getEncodedAuthority();
            if (scheme != null && authority != null) {
                return scheme.toLowerCase(java.util.Locale.ROOT) + "://" + authority;
            }
        } catch (RuntimeException ignored) {
            // fall through to the raw base URL
        }
        return baseUrl;
    }
}
