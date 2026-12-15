package com.zijun.codexmobile;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Password login screen for one codex-web server channel. The password is
 * posted to /api/login on a background thread; on success the activity returns
 * RESULT_OK so the caller can reload its data.
 */
public class LoginActivity extends Activity {
    public static final String EXTRA_NAME = "name";
    public static final String EXTRA_URL = "url";

    private final Handler main = new Handler(Looper.getMainLooper());
    private ExecutorService exec;
    private ApiClient api;
    private EditText passwordInput;
    private Button loginButton;
    private TextView errorView;
    private ProgressBar progressView;
    private boolean busy;
    private boolean destroyed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_login);
        exec = Executors.newSingleThreadExecutor();

        String name = getIntent().getStringExtra(EXTRA_NAME);
        if (name == null || name.trim().isEmpty()) {
            name = getString(R.string.app_name);
        }
        String url = getIntent().getStringExtra(EXTRA_URL);
        if (url == null) {
            url = "";
        }
        api = new ApiClient(this, url);

        LinearLayout root = findViewById(R.id.root);
        SystemBars.apply(this, root, root);

        TextView title = findViewById(R.id.title);
        title.setText(R.string.app_name);
        TextView subtitle = findViewById(R.id.subtitle);
        subtitle.setText(getString(R.string.login_subtitle, name, url));

        passwordInput = findViewById(R.id.password_input);
        loginButton = findViewById(R.id.login_button);
        errorView = findViewById(R.id.error);

        progressView = new ProgressBar(this);
        int size = dp(24);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(size, size);
        lp.gravity = Gravity.CENTER_HORIZONTAL;
        lp.topMargin = dp(8);
        progressView.setLayoutParams(lp);
        progressView.setVisibility(View.GONE);
        // Right after login_button, before the error line.
        root.addView(progressView, 5);

        loginButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                attemptLogin();
            }
        });
        passwordInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, android.view.KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_DONE
                        || actionId == EditorInfo.IME_ACTION_GO
                        || actionId == EditorInfo.IME_ACTION_SEND) {
                    attemptLogin();
                    return true;
                }
                if (event != null
                        && event.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER
                        && event.getAction() == android.view.KeyEvent.ACTION_DOWN) {
                    attemptLogin();
                    return true;
                }
                return false;
            }
        });
    }

    private void attemptLogin() {
        if (busy || destroyed) {
            return;
        }
        final String password = passwordInput.getText().toString();
        if (password.trim().isEmpty()) {
            errorView.setText(R.string.login_error_empty);
            passwordInput.requestFocus();
            return;
        }
        errorView.setText("");
        setBusy(true);
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    api.login(password);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            setResult(RESULT_OK);
                            finish();
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    final int messageRes = loginErrorResource(e);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            setBusy(false);
                            errorView.setText(messageRes);
                            passwordInput.requestFocus();
                        }
                    });
                } catch (RuntimeException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            setBusy(false);
                            errorView.setText(R.string.login_error_generic);
                            passwordInput.requestFocus();
                        }
                    });
                }
            }
        });
    }

    private static int loginErrorResource(ApiClient.ApiException e) {
        switch (e.status) {
            case 401:
                return R.string.login_error_wrong;
            case 429:
                return R.string.login_error_rate;
            case 400:
                return R.string.login_error_disabled;
            case 0:
                return R.string.login_error_network;
            default:
                return R.string.login_error_generic;
        }
    }

    private void setBusy(boolean value) {
        busy = value;
        loginButton.setEnabled(!value);
        loginButton.setAlpha(value ? 0.5f : 1f);
        passwordInput.setEnabled(!value);
        progressView.setVisibility(value ? View.VISIBLE : View.GONE);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        main.removeCallbacksAndMessages(null);
        if (exec != null) {
            exec.shutdownNow();
        }
        super.onDestroy();
    }
}
