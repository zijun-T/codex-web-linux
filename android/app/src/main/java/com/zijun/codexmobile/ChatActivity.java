package com.zijun.codexmobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native thread view: message history, streaming replies (SSE), approvals and
 * the composer. All rendering uses local Android views; the server is only
 * asked for data through /m/api.
 */
public class ChatActivity extends Activity implements ChatViews.ApprovalListener {
    public static final String EXTRA_NAME = "name";
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_THREAD_ID = "thread_id";
    public static final String EXTRA_THREAD_TITLE = "thread_title";
    public static final String EXTRA_THREAD_CWD = "thread_cwd";

    private static final int REQUEST_LOGIN = 2001;

    private String channelName = "";
    private String channelUrl = "";
    private String threadId = "";
    private String threadTitle = "";
    private String threadCwd = "";

    private ApiClient api;
    private ExecutorService exec;
    private Handler main;

    private LinearLayout messagesContainer;
    private ScrollView scrollView;
    private EditText input;
    private Button sendButton;
    private Button stopButton;
    private TextView statusView;
    private TextView titleView;
    private TextView threadCwdView;
    private ProgressBar progressBar;

    private final List<Models.Message> messages = new ArrayList<>();
    private final List<Models.Approval> approvals = new ArrayList<>();

    private boolean destroyed;
    private boolean loading;
    private boolean loaded;
    private boolean resumed;
    private boolean sending;
    private boolean stopping;
    private boolean streaming;
    private boolean awaitingLogin;
    private boolean reloadOnResume;
    private boolean reloadAfterLoad;
    private boolean sseReconnecting;

    private String streamingText = "";
    private String streamingTurnId = "";
    private String approvalBusyId;
    private ChatViews.Bubble streamingBubble;
    private ApiClient.StreamHandle streamHandle;
    private int streamGeneration;
    private Runnable pendingStreamRender;
    private int localMessageSeq;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        exec = Executors.newSingleThreadExecutor();
        main = new Handler(Looper.getMainLooper());

        channelName = safe(getIntent().getStringExtra(EXTRA_NAME), getString(R.string.app_name));
        channelUrl = safe(getIntent().getStringExtra(EXTRA_URL), "");
        threadId = safe(getIntent().getStringExtra(EXTRA_THREAD_ID), "");
        threadTitle = safe(getIntent().getStringExtra(EXTRA_THREAD_TITLE), "");
        threadCwd = safe(getIntent().getStringExtra(EXTRA_THREAD_CWD), "");
        if (channelUrl.isEmpty() || threadId.isEmpty()) {
            finish();
            return;
        }

        setContentView(R.layout.activity_chat);
        api = new ApiClient(this, channelUrl);

        messagesContainer = findViewById(R.id.messages);
        scrollView = findViewById(R.id.scroll);
        input = findViewById(R.id.composer_input);
        sendButton = findViewById(R.id.send_button);
        stopButton = findViewById(R.id.stop_button);
        statusView = findViewById(R.id.status);
        titleView = findViewById(R.id.title);
        threadCwdView = findViewById(R.id.thread_cwd);
        progressBar = findViewById(R.id.progress);

        SystemBars.apply(this, findViewById(R.id.header), findViewById(R.id.root));
        titleView.setText(threadTitle.isEmpty() ? getString(R.string.chat_title) : threadTitle);
        updateThreadCwd();

        findViewById(R.id.back_button).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });
        findViewById(R.id.refresh_button).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadThread(false);
            }
        });
        findViewById(R.id.menu_button).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showMenu(v);
            }
        });

        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {
            }

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                updateComposer();
            }

            @Override
            public void afterTextChanged(Editable s) {
            }
        });

        sendButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                sendMessage();
            }
        });
        stopButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopTurn();
            }
        });

        updateComposer();
        loadThread(true);
    }

    @Override
    protected void onStart() {
        super.onStart();
        resumed = true;
        if (loaded) {
            startStream();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (reloadOnResume) {
            reloadOnResume = false;
            loadThread(false);
        }
    }

    @Override
    protected void onStop() {
        resumed = false;
        stopStream();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        stopStream();
        cancelStreamRender();
        if (exec != null) {
            exec.shutdownNow();
        }
        if (main != null) {
            main.removeCallbacksAndMessages(null);
        }
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_LOGIN) {
            return;
        }
        awaitingLogin = false;
        if (resultCode == RESULT_OK) {
            reloadOnResume = true;
        } else {
            finish();
        }
    }

    private static String safe(String value, String fallback) {
        return value == null || value.isEmpty() ? fallback : value;
    }

    // --- data loading ---------------------------------------------------------

    private void loadThread(final boolean showLoading) {
        if (destroyed) {
            return;
        }
        if (loading) {
            reloadAfterLoad = true;
            return;
        }
        loading = true;
        if (progressBar != null) {
            progressBar.setVisibility(View.VISIBLE);
        }
        if (showLoading && !loaded) {
            showLoadingState();
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject json = api.getJson("/m/api/threads/" + Uri.encode(threadId));
                    final Models.ThreadDetail detail = Models.parseThreadDetail(json);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            loading = false;
                            if (progressBar != null) {
                                progressBar.setVisibility(View.GONE);
                            }
                            boolean initial = !loaded;
                            loaded = true;
                            applyDetail(detail, initial);
                            if (resumed) {
                                startStream();
                            }
                            if (reloadAfterLoad) {
                                reloadAfterLoad = false;
                                loadThread(false);
                            }
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            loading = false;
                            if (progressBar != null) {
                                progressBar.setVisibility(View.GONE);
                            }
                            if (e.unauthorized()) {
                                promptLogin();
                            } else if (!loaded) {
                                showErrorState(e);
                            } else {
                                toast(errorText(e));
                            }
                            if (reloadAfterLoad) {
                                reloadAfterLoad = false;
                                loadThread(false);
                            }
                        }
                    });
                }
            }
        });
    }

    private void applyDetail(Models.ThreadDetail detail, boolean initial) {
        messages.clear();
        messages.addAll(detail.messages);
        approvals.clear();
        approvals.addAll(detail.pending);
        if (detail.title != null && !detail.title.isEmpty()) {
            threadTitle = detail.title;
            titleView.setText(threadTitle);
        }
        if (detail.cwd != null && !detail.cwd.isEmpty()) {
            threadCwd = detail.cwd;
            updateThreadCwd();
        }
        renderAll(initial);
    }

    private void updateThreadCwd() {
        if (threadCwdView == null) {
            return;
        }
        String cwd = threadCwd == null ? "" : threadCwd.trim();
        if (cwd.isEmpty()) {
            threadCwdView.setVisibility(View.GONE);
        } else {
            threadCwdView.setText(getString(R.string.thread_cwd_format, cwd));
            threadCwdView.setVisibility(View.VISIBLE);
        }
    }

    private void showLoadingState() {
        messagesContainer.removeAllViews();
        TextView loadingView = new TextView(this);
        loadingView.setText(R.string.chat_loading);
        loadingView.setTextSize(14);
        loadingView.setTextColor(getColor(R.color.text_secondary));
        loadingView.setGravity(Gravity.CENTER);
        loadingView.setPadding(0, dp(32), 0, 0);
        messagesContainer.addView(loadingView);
    }

    private void showErrorState(ApiClient.ApiException error) {
        streaming = false;
        streamingText = "";
        streamingTurnId = "";
        streamingBubble = null;
        approvals.clear();
        updateComposer();
        messagesContainer.removeAllViews();

        LinearLayout state = new LinearLayout(this);
        state.setOrientation(LinearLayout.VERTICAL);
        state.setGravity(Gravity.CENTER);
        state.setPadding(dp(12), dp(48), dp(12), dp(12));
        state.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView title = new TextView(this);
        title.setText(R.string.chat_error);
        title.setTextSize(17);
        title.setTextColor(getColor(R.color.text_primary));
        title.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        state.addView(title);

        TextView message = new TextView(this);
        message.setText(errorText(error));
        message.setTextSize(13);
        message.setTextColor(getColor(R.color.text_secondary));
        message.setGravity(Gravity.CENTER);
        message.setPadding(0, dp(8), 0, 0);
        message.setLineSpacing(0, 1.15f);
        state.addView(message);

        Button retry = new Button(this, null, 0, R.style.SecondaryButton);
        retry.setText(R.string.retry);
        retry.setAllCaps(false);
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, dp(44));
        retryParams.setMargins(0, dp(16), 0, 0);
        retry.setLayoutParams(retryParams);
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadThread(true);
            }
        });
        state.addView(retry);
        messagesContainer.addView(state);
    }

    private String errorText(ApiClient.ApiException error) {
        if (error == null) {
            return getString(R.string.chat_error);
        }
        if (error.status == 404) {
            return getString(R.string.chat_error_not_found);
        }
        if (error.status == 503) {
            return getString(R.string.chat_error_host);
        }
        if (error.status == 0) {
            return getString(R.string.chat_error_network);
        }
        return error.getMessage();
    }

    // --- streaming ------------------------------------------------------------

    private void startStream() {
        if (streamHandle != null || destroyed || !resumed) {
            return;
        }
        final int generation = ++streamGeneration;
        sseReconnecting = false;
        streamHandle = api.streamEvents(threadId, new ApiClient.StreamListener() {
            @Override
            public void onOpen() {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (generation != streamGeneration || destroyed) {
                            return;
                        }
                        sseReconnecting = false;
                        updateComposer();
                    }
                });
            }

            @Override
            public void onEvent(final String event, String id, final JSONObject data) {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (generation != streamGeneration || destroyed) {
                            return;
                        }
                        handleEvent(event, data);
                    }
                });
            }

            @Override
            public void onError(final ApiClient.ApiException error, final boolean willRetry) {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (generation != streamGeneration || destroyed) {
                            return;
                        }
                        if (error.unauthorized()) {
                            stopStream();
                            promptLogin();
                            return;
                        }
                        sseReconnecting = willRetry;
                        updateComposer();
                    }
                });
            }
        });
    }

    private void stopStream() {
        streamGeneration++;
        if (streamHandle != null) {
            streamHandle.close();
            streamHandle = null;
        }
        sseReconnecting = false;
    }

    private void handleEvent(String event, JSONObject data) {
        if (data == null) {
            data = new JSONObject();
        }
        if ("ready".equals(event)) {
            handleReady(data);
        } else if ("delta".equals(event)) {
            handleDelta(data);
        } else if ("done".equals(event)) {
            handleDone(data);
        } else if ("approval".equals(event)) {
            handleApproval(data);
        } else if ("error".equals(event)) {
            String message = data.optString("message", "");
            if (!message.isEmpty()) {
                toast(message);
            }
            String code = data.optString("code", "");
            if (!code.isEmpty() && !"threads_changed".equals(code)) {
                loadThread(false);
            }
        }
    }

    private void handleReady(JSONObject data) {
        JSONObject activeTurn = data.optJSONObject("activeTurn");
        if (activeTurn != null) {
            String turnId = activeTurn.optString("turnId", "");
            if (!turnId.isEmpty()) {
                streamingTurnId = turnId;
            }
            String text = activeTurn.optString("text", "");
            if (!text.isEmpty() || !streaming) {
                streaming = true;
                streamingText = text;
                renderAll(false);
            }
            updateComposer();
        }
        if (data.optBoolean("resync", false)) {
            loadThread(false);
        }
    }

    private void handleDelta(JSONObject data) {
        String text = data.optString("text", "");
        if (text.isEmpty()) {
            return;
        }
        String turnId = data.optString("turnId", "");
        if (!turnId.isEmpty()) {
            streamingTurnId = turnId;
        }
        if (!streaming) {
            streaming = true;
            streamingText = text;
            renderAll(false);
            updateComposer();
        } else {
            streamingText += text;
            scheduleStreamRender();
        }
    }

    private void handleDone(JSONObject data) {
        String error = data.optString("error", "");
        if (!error.isEmpty()) {
            toast(error);
        }
        final String finalText = streamingText;
        cancelStreamRender();
        streaming = false;
        streamingText = "";
        streamingTurnId = "";
        streamingBubble = null;
        if (!finalText.trim().isEmpty()) {
            Models.Message local = new Models.Message();
            local.id = "local-" + (++localMessageSeq);
            local.role = "assistant";
            local.text = finalText;
            messages.add(local);
        }
        approvals.clear();
        renderAll(false);
        updateComposer();
        loadThread(false);
    }

    private void handleApproval(JSONObject data) {
        Models.Approval approval = Models.parseApproval(data);
        String id = data.optString("id", approval.id);
        if (id.isEmpty()) {
            return;
        }
        approval.id = id;
        String state = data.optString("state", "pending");
        if ("resolved".equalsIgnoreCase(state)) {
            removeApproval(id);
            renderAll(false);
            return;
        }
        boolean replaced = false;
        for (int i = 0; i < approvals.size(); i++) {
            if (id.equals(approvals.get(i).id)) {
                approvals.set(i, approval);
                replaced = true;
                break;
            }
        }
        if (!replaced) {
            approvals.add(approval);
        }
        renderAll(false);
    }

    private void removeApproval(String id) {
        for (int i = approvals.size() - 1; i >= 0; i--) {
            if (id.equals(approvals.get(i).id)) {
                approvals.remove(i);
            }
        }
    }

    private void scheduleStreamRender() {
        if (pendingStreamRender != null || destroyed) {
            return;
        }
        pendingStreamRender = new Runnable() {
            @Override
            public void run() {
                pendingStreamRender = null;
                if (destroyed || streamingBubble == null) {
                    return;
                }
                boolean near = isNearBottom();
                streamingBubble.body.setText(Markdown.render(streamingText));
                if (near) {
                    scrollToBottom();
                }
            }
        };
        main.postDelayed(pendingStreamRender, 40);
    }

    private void cancelStreamRender() {
        if (pendingStreamRender != null) {
            main.removeCallbacks(pendingStreamRender);
            pendingStreamRender = null;
        }
    }

    // --- rendering ------------------------------------------------------------

    private void renderAll(boolean forceScroll) {
        if (destroyed) {
            return;
        }
        cancelStreamRender();
        boolean nearBottom = forceScroll || isNearBottom();
        messagesContainer.removeAllViews();
        streamingBubble = null;

        if (messages.isEmpty() && !streaming) {
            TextView empty = new TextView(this);
            empty.setText(R.string.chat_empty);
            empty.setTextSize(14);
            empty.setTextColor(getColor(R.color.text_secondary));
            empty.setGravity(Gravity.CENTER);
            empty.setPadding(dp(12), dp(32), dp(12), dp(12));
            messagesContainer.addView(empty);
        }

        for (Models.Message message : messages) {
            String role = message.role == null ? "assistant" : message.role;
            if ("user".equals(role)) {
                messagesContainer.addView(ChatViews.userMessage(this, message.text));
            } else if ("system".equals(role)) {
                messagesContainer.addView(ChatViews.systemMessage(this, message.text));
            } else {
                ChatViews.Bubble bubble = ChatViews.assistantMessage(this, false);
                bubble.body.setText(Markdown.render(message.text));
                messagesContainer.addView(bubble.container);
            }
        }

        if (streaming) {
            streamingBubble = ChatViews.assistantMessage(this, true);
            streamingBubble.body.setText(Markdown.render(streamingText));
            messagesContainer.addView(streamingBubble.container);
        }

        for (Models.Approval approval : approvals) {
            View card = ChatViews.approvalCard(this, approval, this);
            if (approvalBusyId != null && approvalBusyId.equals(approval.id)) {
                setEnabledRecursive(card, false);
            }
            messagesContainer.addView(card);
        }

        if (nearBottom) {
            scrollToBottom();
        }
    }

    private boolean isNearBottom() {
        if (messagesContainer.getHeight() == 0) {
            return true;
        }
        return scrollView.getScrollY() + scrollView.getHeight() >= messagesContainer.getHeight() - dp(120);
    }

    private void scrollToBottom() {
        scrollView.post(new Runnable() {
            @Override
            public void run() {
                if (!destroyed) {
                    scrollView.fullScroll(View.FOCUS_DOWN);
                }
            }
        });
    }

    // --- composer / approvals -------------------------------------------------

    private void updateComposer() {
        if (destroyed || input == null) {
            return;
        }
        boolean busy = sending || streaming;
        input.setEnabled(!busy);
        sendButton.setVisibility(busy ? View.GONE : View.VISIBLE);
        sendButton.setEnabled(!busy && input.getText().toString().trim().length() > 0);
        stopButton.setVisibility(streaming ? View.VISIBLE : View.GONE);
        stopButton.setEnabled(!stopping);

        String status = "";
        if (sending) {
            status = getString(R.string.chat_sending);
        } else if (streaming) {
            status = getString(R.string.chat_generating);
        } else if (sseReconnecting) {
            status = getString(R.string.chat_reconnecting);
        }
        statusView.setText(status);
        statusView.setVisibility(status.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void sendMessage() {
        if (sending || streaming || loading) {
            return;
        }
        String text = input.getText().toString().trim();
        if (text.isEmpty()) {
            return;
        }
        sending = true;
        updateComposer();
        JSONObject body = new JSONObject();
        try {
            body.put("text", text);
        } catch (JSONException ignored) {
            // string value only
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject result = api.postJson(
                            "/m/api/threads/" + Uri.encode(threadId) + "/messages", body);
                    final String turnId = result.optString("turnId", "");
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            sending = false;
                            input.setText("");
                            if (!turnId.isEmpty() && streamingTurnId.isEmpty()) {
                                streamingTurnId = turnId;
                            }
                            updateComposer();
                            scrollToBottom();
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            sending = false;
                            updateComposer();
                            if (e.unauthorized()) {
                                promptLogin();
                            } else if ("turn_in_progress".equals(e.code) || e.status == 409) {
                                toast(getString(R.string.chat_turn_busy));
                            } else {
                                toast(getString(R.string.chat_send_failed) + "：" + errorText(e));
                            }
                        }
                    });
                }
            }
        });
    }

    private void stopTurn() {
        if (stopping || !streaming) {
            return;
        }
        stopping = true;
        updateComposer();
        JSONObject body = new JSONObject();
        try {
            if (streamingTurnId != null && !streamingTurnId.isEmpty()) {
                body.put("turnId", streamingTurnId);
            }
        } catch (JSONException ignored) {
            // string value only
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    api.postJson("/m/api/threads/" + Uri.encode(threadId) + "/interrupt", body);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            stopping = false;
                            updateComposer();
                            toast(getString(R.string.chat_stop_sent));
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            stopping = false;
                            updateComposer();
                            if (e.unauthorized()) {
                                promptLogin();
                            } else if (e.status != 409) {
                                toast(getString(R.string.chat_stop_failed) + "：" + errorText(e));
                            }
                        }
                    });
                }
            }
        });
    }

    @Override
    public void onSubmit(final Models.Approval approval, final String decision,
                         final String text, final View card) {
        if (destroyed || approvalBusyId != null) {
            return;
        }
        approvalBusyId = approval.id;
        setEnabledRecursive(card, false);
        JSONObject body = new JSONObject();
        try {
            body.put("decision", decision);
            if (text != null && !text.isEmpty()) {
                body.put("text", text);
            }
        } catch (JSONException ignored) {
            // string values only
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    api.postJson("/m/api/approvals/" + Uri.encode(approval.id), body);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            approvalBusyId = null;
                            removeApproval(approval.id);
                            toast(getString(R.string.chat_approval_sent));
                            renderAll(false);
                            loadThread(false);
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            approvalBusyId = null;
                            if (e.unauthorized()) {
                                promptLogin();
                            } else if ("approval_not_found".equals(e.code) || e.status == 404) {
                                removeApproval(approval.id);
                                renderAll(false);
                                loadThread(false);
                            } else {
                                setEnabledRecursive(card, true);
                                toast(getString(R.string.chat_approval_failed) + "：" + errorText(e));
                            }
                        }
                    });
                }
            }
        });
    }

    // --- login / menu ---------------------------------------------------------

    private void promptLogin() {
        if (awaitingLogin || destroyed) {
            return;
        }
        awaitingLogin = true;
        stopStream();
        Intent intent = new Intent(this, LoginActivity.class);
        intent.putExtra(LoginActivity.EXTRA_NAME, channelName);
        intent.putExtra(LoginActivity.EXTRA_URL, channelUrl);
        startActivityForResult(intent, REQUEST_LOGIN);
    }

    private void showMenu(View anchor) {
        PopupMenu menu = new PopupMenu(this, anchor);
        menu.getMenu().add(0, 1, 0, R.string.menu_settings);
        menu.getMenu().add(0, 2, 1, R.string.refresh);
        menu.setOnMenuItemClickListener(new PopupMenu.OnMenuItemClickListener() {
            @Override
            public boolean onMenuItemClick(android.view.MenuItem item) {
                if (item.getItemId() == 1) {
                    SettingsDialog.show(ChatActivity.this, api, exec, main, new SettingsDialog.Listener() {
                        @Override
                        public void onUnauthorized() {
                            promptLogin();
                        }

                        @Override
                        public void onError(String message) {
                            if (!destroyed) {
                                toast(message);
                            }
                        }

                        @Override
                        public void onChanged() {
                            // Model selection is global; nothing in the thread view needs rebuilding.
                        }
                    });
                    return true;
                }
                if (item.getItemId() == 2) {
                    loadThread(false);
                    return true;
                }
                return false;
            }
        });
        menu.show();
    }

    private void toast(String message) {
        if (destroyed || message == null || message.isEmpty()) {
            return;
        }
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private static void setEnabledRecursive(View view, boolean enabled) {
        view.setEnabled(enabled);
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                setEnabledRecursive(group.getChildAt(i), enabled);
            }
        }
    }

    private int dp(float value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
