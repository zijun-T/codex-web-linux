package com.zijun.codexmobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Persists the channel list (name + base URL) and the last used channel in
 * SharedPreferences as a small JSON array. No other storage or network access.
 */
public final class ChannelStore {
    private static final String PREFS_NAME = "codex_mobile";
    private static final String KEY_CHANNELS = "channels";
    private static final String KEY_SELECTED_URL = "selected_url";

    private final SharedPreferences prefs;

    public ChannelStore(Context context) {
        this.prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public List<Channel> loadChannels() {
        List<Channel> out = new ArrayList<>();
        String raw = prefs.getString(KEY_CHANNELS, null);
        if (raw == null || raw.isEmpty()) {
            return out;
        }
        try {
            JSONArray array = new JSONArray(raw);
            for (int i = 0; i < array.length(); i++) {
                JSONObject item = array.optJSONObject(i);
                if (item == null) {
                    continue;
                }
                String name = item.optString("name", "").trim();
                String url = item.optString("url", "").trim();
                if (name.isEmpty() || url.isEmpty()) {
                    continue;
                }
                out.add(new Channel(name, url));
            }
        } catch (JSONException ignored) {
            // Corrupt or hand-edited prefs: start from an empty list instead of crashing.
        }
        return out;
    }

    public void saveChannels(List<Channel> channels) {
        JSONArray array = new JSONArray();
        for (Channel channel : channels) {
            JSONObject item = new JSONObject();
            try {
                item.put("name", channel.name);
                item.put("url", channel.url);
            } catch (JSONException ignored) {
                // Only string values are written, so this cannot realistically fail.
            }
            array.put(item);
        }
        prefs.edit().putString(KEY_CHANNELS, array.toString()).apply();
    }

    public String getSelectedUrl() {
        return prefs.getString(KEY_SELECTED_URL, null);
    }

    public void setSelectedUrl(String url) {
        if (url == null) {
            prefs.edit().remove(KEY_SELECTED_URL).apply();
        } else {
            prefs.edit().putString(KEY_SELECTED_URL, url).apply();
        }
    }

    /**
     * Normalizes user input into a base server URL: scheme://host[:port][/path],
     * with no trailing slash and no trailing "/m". Missing schemes default to http.
     *
     * @throws IllegalArgumentException when the input is not a usable http(s) URL.
     */
    public static String normalizeBaseUrl(String input) {
        String value = input == null ? "" : input.trim();
        if (value.isEmpty()) {
            throw new IllegalArgumentException("empty url");
        }
        if (!value.contains("://")) {
            value = "http://" + value;
        }
        Uri uri;
        try {
            uri = Uri.parse(value);
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("unparsable url", e);
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) {
            throw new IllegalArgumentException("unsupported scheme");
        }
        String host = uri.getHost();
        if (host == null || host.isEmpty()) {
            throw new IllegalArgumentException("missing host");
        }
        String authority = uri.getEncodedAuthority();
        if (authority == null || authority.isEmpty()) {
            throw new IllegalArgumentException("missing authority");
        }
        int at = authority.lastIndexOf('@');
        if (at >= 0) {
            // Do not persist credentials embedded in the URL.
            authority = authority.substring(at + 1);
        }
        String path = uri.getEncodedPath();
        if (path == null) {
            path = "";
        }
        while (path.endsWith("/")) {
            path = path.substring(0, path.length() - 1);
        }
        if (path.equals("/m")) {
            path = "";
        } else if (path.endsWith("/m")) {
            path = path.substring(0, path.length() - 2);
        }
        while (path.endsWith("/")) {
            path = path.substring(0, path.length() - 1);
        }
        Uri.Builder builder = new Uri.Builder()
                .scheme(scheme)
                .encodedAuthority(authority);
        if (!path.isEmpty() && !path.equals("/")) {
            builder.encodedPath(path);
        }
        return builder.build().toString();
    }

    /** The in-app entry point for a channel: {@code <base>/m}. */
    public static String mobileUrl(String baseUrl) {
        String base = baseUrl == null ? "" : baseUrl.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base + "/m";
    }
}
