package com.zijun.codexmobile;

/** A saved codex-web server (channel): display name + normalized base URL. */
public final class Channel {
    public final String name;
    public final String url;

    public Channel(String name, String url) {
        this.name = name;
        this.url = url;
    }
}
