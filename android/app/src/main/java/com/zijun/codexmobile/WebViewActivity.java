package com.zijun.codexmobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Locale;

/**
 * Opens one channel's mobile client at {@code <base>/m} in a WebView.
 *
 * Everything on the channel's own host (the /m app, /login, /api/login,
 * static assets) stays inside this WebView, so the server's 401 ->
 * /login?next=... cookie flow runs end to end. Links to other hosts open in
 * the system browser. Cookies are stored by CookieManager and flushed when the
 * activity pauses.
 */
public class WebViewActivity extends Activity {
    public static final String EXTRA_NAME = "com.zijun.codexmobile.extra.NAME";
    public static final String EXTRA_URL = "com.zijun.codexmobile.extra.URL";
    private static final String STATE_LAST_URL = "state_last_url";

    private WebView webView;
    private View errorView;
    private TextView errorDetail;
    private Button retryButton;
    private ProgressBar progressBar;
    private String channelName;
    private String baseUrl;
    private String startUrl;
    private String baseHost;
    private String lastUrl;
    private boolean hasValidBase;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        channelName = displayName(getIntent().getStringExtra(EXTRA_NAME));
        baseUrl = trimBase(getIntent().getStringExtra(EXTRA_URL));
        Uri baseUri = Uri.parse(baseUrl);
        baseHost = baseUri.getHost();
        hasValidBase = baseHost != null && !baseHost.isEmpty()
                && (baseUrl.startsWith("http://") || baseUrl.startsWith("https://"));
        startUrl = hasValidBase ? ChannelStore.mobileUrl(baseUrl) : null;
        lastUrl = startUrl;

        setTitle(channelName);
        setContentView(R.layout.activity_webview);
        SystemBars.apply(this, findViewById(R.id.top_bar), findViewById(R.id.root));

        ((TextView) findViewById(R.id.title)).setText(channelName);
        ((TextView) findViewById(R.id.subtitle)).setText(baseUrl);
        progressBar = findViewById(R.id.progress);
        errorView = findViewById(R.id.error_view);
        errorDetail = findViewById(R.id.error_detail);
        retryButton = findViewById(R.id.retry_button);
        webView = findViewById(R.id.webview);

        findViewById(R.id.back_button).setOnClickListener(v -> finish());
        findViewById(R.id.refresh_button).setOnClickListener(v -> reload());
        retryButton.setOnClickListener(v -> {
            hideError();
            if (lastUrl != null && !lastUrl.isEmpty()) {
                webView.loadUrl(lastUrl);
            } else if (startUrl != null) {
                webView.loadUrl(startUrl);
            }
        });

        configureWebView();

        if (!hasValidBase) {
            showError(getString(R.string.error_bad_url) + "\n" + baseUrl, false);
            return;
        }
        if (savedInstanceState != null) {
            lastUrl = savedInstanceState.getString(STATE_LAST_URL, startUrl);
            if (webView.restoreState(savedInstanceState) != null) {
                return;
            }
        }
        webView.loadUrl(startUrl);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString(settings.getUserAgentString() + " CodexMobile/" + appVersion());

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setBackgroundColor(0xFFFFFFFF);
        webView.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                lastUrl = url;
                hideError();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.INVISIBLE);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showError(describeError(error.getErrorCode()) + "\n" + request.getUrl(), true);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler,
                                           android.net.http.SslError error) {
                // Never proceed past a certificate error; surface it and stop.
                handler.cancel();
                showError(getString(R.string.error_ssl_invalid)
                        + (error != null ? "\n" + error.getUrl() : ""), true);
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (progressBar == null) {
                    return;
                }
                if (newProgress >= 100) {
                    progressBar.setProgress(100);
                    progressBar.setVisibility(View.INVISIBLE);
                } else {
                    progressBar.setProgress(newProgress);
                    progressBar.setVisibility(View.VISIBLE);
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture,
                                          Message resultMsg) {
                if (!hasValidBase || resultMsg == null
                        || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                    return false;
                }
                // target="_blank" / window.open(): route the requested URL through
                // the same policy instead of opening a popup WebView.
                final WebView popup = new WebView(WebViewActivity.this);
                popup.getSettings().setJavaScriptEnabled(true);
                popup.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        Uri uri = request.getUrl();
                        String scheme = uri.getScheme() == null
                                ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                        if (scheme.equals("about") || scheme.equals("javascript")
                                || scheme.equals("data") || scheme.equals("blob")) {
                            return true;
                        }
                        if (!handleNavigation(uri) && webView != null) {
                            webView.loadUrl(uri.toString());
                        }
                        if (webView != null) {
                            webView.post(new Runnable() {
                                @Override
                                public void run() {
                                    popup.stopLoading();
                                    popup.destroy();
                                }
                            });
                        }
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(popup);
                resultMsg.sendToTarget();
                return true;
            }
        });
    }

    /**
     * Returns true when the navigation was handled here (external app) and must
     * not load in the WebView that asked. Same-host http(s) URLs return false so
     * the WebView loads them itself (including /login and redirects).
     */
    private boolean handleNavigation(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("http") || scheme.equals("https")) {
            String host = uri.getHost();
            if (baseHost != null && baseHost.equalsIgnoreCase(host)) {
                return false;
            }
            openExternal(uri);
            return true;
        }
        if (scheme.equals("about") || scheme.equals("javascript")
                || scheme.equals("data") || scheme.equals("blob")) {
            return false;
        }
        openExternal(uri);
        return true;
    }

    private void openExternal(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, R.string.no_external_app, Toast.LENGTH_SHORT).show();
        }
    }

    private void reload() {
        if (!hasValidBase || webView == null) {
            return;
        }
        hideError();
        String current = webView.getUrl();
        if (current != null && !current.isEmpty() && !"about:blank".equals(current)) {
            webView.reload();
        } else if (lastUrl != null && !lastUrl.isEmpty()) {
            webView.loadUrl(lastUrl);
        } else if (startUrl != null) {
            webView.loadUrl(startUrl);
        }
    }

    private void showError(String detail, boolean canRetry) {
        if (errorView == null) {
            return;
        }
        errorDetail.setText(detail);
        retryButton.setVisibility(canRetry ? View.VISIBLE : View.GONE);
        errorView.setVisibility(View.VISIBLE);
        progressBar.setVisibility(View.INVISIBLE);
    }

    private void hideError() {
        if (errorView != null) {
            errorView.setVisibility(View.GONE);
        }
    }

    private String describeError(int code) {
        switch (code) {
            case WebViewClient.ERROR_HOST_LOOKUP:
                return getString(R.string.error_host_lookup);
            case WebViewClient.ERROR_CONNECT:
                return getString(R.string.error_connect);
            case WebViewClient.ERROR_TIMEOUT:
                return getString(R.string.error_timeout);
            case WebViewClient.ERROR_FAILED_SSL_HANDSHAKE:
                return getString(R.string.error_ssl_handshake);
            case WebViewClient.ERROR_BAD_URL:
                return getString(R.string.error_bad_url);
            default:
                return getString(R.string.error_generic, code);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString(STATE_LAST_URL, lastUrl);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(new WebViewClient());
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private static String displayName(String value) {
        String name = value == null ? "" : value.trim();
        return name.isEmpty() ? "Codex Mobile" : name;
    }

    private static String trimBase(String value) {
        String base = value == null ? "" : value.trim();
        while (base.endsWith("/")) {
            base = base.substring(0, base.length() - 1);
        }
        return base;
    }

    private String appVersion() {
        try {
            String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            return version == null || version.isEmpty() ? "1.0" : version;
        } catch (Exception e) {
            return "1.0";
        }
    }
}
