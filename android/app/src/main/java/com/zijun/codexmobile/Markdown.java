package com.zijun.codexmobile;

import android.text.Html;
import android.text.Spanned;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Minimal Markdown to HTML conversion for assistant messages. Covers the
 * common subset (fenced code blocks, inline code, bold, italic, links,
 * headings, bullet lists). HTML is then handed to Html.fromHtml so the app
 * keeps a native TextView without any web view.
 */
final class Markdown {
    private Markdown() {
    }

    private static final Pattern INLINE_CODE = Pattern.compile("`([^`]+)`");
    private static final Pattern LINK = Pattern.compile("\\[([^\\]]+)\\]\\((https?://[^)\\s]+)\\)");
    private static final Pattern BOLD_STAR = Pattern.compile("\\*\\*([^*]+)\\*\\*");
    private static final Pattern BOLD_UNDERSCORE = Pattern.compile("__([^_]+)__");
    private static final Pattern STRIKE = Pattern.compile("~~([^~]+)~~");
    private static final Pattern ITALIC = Pattern.compile("(?<!\\*)\\*([^*\\n]+)\\*(?!\\*)");

    static CharSequence render(String source) {
        if (source == null || source.isEmpty()) {
            return "";
        }
        String html = toHtml(source);
        Spanned spanned;
        try {
            spanned = Html.fromHtml(html, Html.FROM_HTML_MODE_LEGACY);
        } catch (RuntimeException e) {
            return source;
        }
        return spanned;
    }

    private static String toHtml(String source) {
        String text = source.replace("\r\n", "\n").replace('\r', '\n');
        String[] lines = text.split("\n", -1);
        StringBuilder out = new StringBuilder();
        StringBuilder code = new StringBuilder();
        boolean inCode = false;
        for (String raw : lines) {
            String line = raw;
            String trimmed = line.trim();
            if (trimmed.startsWith("```")) {
                if (inCode) {
                    out.append("<br><pre>").append(escapeHtml(code.toString()))
                            .append("</pre><br>");
                    code.setLength(0);
                    inCode = false;
                } else {
                    inCode = true;
                }
                continue;
            }
            if (inCode) {
                code.append(line).append('\n');
                continue;
            }
            if (trimmed.isEmpty()) {
                out.append("<br>");
                continue;
            }
            int hashes = 0;
            while (hashes < 6 && hashes < line.length() && line.charAt(hashes) == '#') {
                hashes++;
            }
            if (hashes > 0 && hashes < line.length() && line.charAt(hashes) == ' ') {
                out.append("<br><b>").append(inline(line.substring(hashes + 1)))
                        .append("</b><br>");
                continue;
            }
            if (trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ")) {
                out.append("• ").append(inline(trimmed.substring(2))).append("<br>");
                continue;
            }
            out.append(inline(trimmed)).append("<br>");
        }
        if (inCode) {
            out.append("<br><pre>").append(escapeHtml(code.toString())).append("</pre><br>");
        }
        return out.toString();
    }

    private static String inline(String text) {
        if (text.isEmpty()) {
            return "";
        }
        List<String> codes = new ArrayList<>();
        StringBuilder protectedText = new StringBuilder();
        int index = 0;
        while (index < text.length()) {
            char ch = text.charAt(index);
            if (ch == '`') {
                int end = text.indexOf('`', index + 1);
                if (end > index + 1) {
                    codes.add(text.substring(index + 1, end));
                    protectedText.append('\u0000').append(codes.size() - 1).append('\u0001');
                    index = end + 1;
                    continue;
                }
            }
            protectedText.append(ch);
            index++;
        }
        String value = escapeHtml(protectedText.toString());
        value = replace(value, LINK, new Wrapper() {
            @Override
            public String wrap(String label, String url) {
                return "<a href=\"" + url + "\">" + label + "</a>";
            }
        });
        value = replace(value, BOLD_STAR, new Wrapper() {
            @Override
            public String wrap(String body, String ignored) {
                return "<b>" + body + "</b>";
            }
        });
        value = replace(value, BOLD_UNDERSCORE, new Wrapper() {
            @Override
            public String wrap(String body, String ignored) {
                return "<b>" + body + "</b>";
            }
        });
        value = replace(value, STRIKE, new Wrapper() {
            @Override
            public String wrap(String body, String ignored) {
                return "<s>" + body + "</s>";
            }
        });
        value = replace(value, ITALIC, new Wrapper() {
            @Override
            public String wrap(String body, String ignored) {
                return "<i>" + body + "</i>";
            }
        });
        for (int i = 0; i < codes.size(); i++) {
            value = value.replace("\u0000" + i + "\u0001",
                    "<tt>" + escapeHtml(codes.get(i)) + "</tt>");
        }
        return value;
    }

    private interface Wrapper {
        String wrap(String first, String second);
    }

    private static String replace(String text, Pattern pattern, Wrapper wrapper) {
        Matcher matcher = pattern.matcher(text);
        StringBuffer out = new StringBuffer();
        while (matcher.find()) {
            String first = matcher.group(1);
            String second = matcher.groupCount() >= 2 ? matcher.group(2) : "";
            String replacement = wrapper.wrap(first, second);
            matcher.appendReplacement(out, Matcher.quoteReplacement(replacement));
        }
        matcher.appendTail(out);
        return out.toString();
    }

    private static String escapeHtml(String value) {
        if (value == null) {
            return "";
        }
        return value.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }
}
