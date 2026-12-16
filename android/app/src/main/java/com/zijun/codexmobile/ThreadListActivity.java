package com.zijun.codexmobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.format.DateUtils;
import android.view.LayoutInflater;
import android.view.Menu;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.PopupMenu;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lists the threads of one codex-web channel and starts new ones. Network work
 * runs on a private background executor; every UI touch happens on the main
 * thread.
 */
public class ThreadListActivity extends Activity {
    public static final String EXTRA_NAME = "name";
    public static final String EXTRA_URL = "url";

    private static final int REQUEST_LOGIN = 1001;
    private static final int MENU_SETTINGS = 1;
    private static final int MENU_SWITCH_CHANNEL = 2;
    private static final int MENU_LOGOUT = 3;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Models.ThreadSummary> threads = new ArrayList<>();
    private ExecutorService exec;
    private ApiClient api;
    private ChannelStore channelStore;
    private String channelName;
    private String channelUrl;
    private ThreadAdapter adapter;

    private ProgressBar progress;
    private ListView listView;
    private View stateView;
    private TextView stateTitle;
    private TextView stateMessage;
    private Button retryButton;
    private Button newThreadButton;

    private boolean loading;
    private boolean reloadQueued;
    private boolean awaitingLogin;
    private boolean destroyed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_threads);
        exec = Executors.newSingleThreadExecutor();

        channelName = getIntent().getStringExtra(EXTRA_NAME);
        if (channelName == null || channelName.trim().isEmpty()) {
            channelName = getString(R.string.app_name);
        }
        channelUrl = getIntent().getStringExtra(EXTRA_URL);
        if (channelUrl == null) {
            channelUrl = "";
        }
        api = new ApiClient(this, channelUrl);
        channelStore = new ChannelStore(this);

        SystemBars.apply(this, findViewById(R.id.header), findViewById(R.id.root));

        TextView title = findViewById(R.id.title);
        title.setText(channelName);
        TextView subtitle = findViewById(R.id.subtitle);
        subtitle.setText(channelUrl);

        ImageButton backButton = findViewById(R.id.back_button);
        backButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });

        progress = findViewById(R.id.progress);
        listView = findViewById(R.id.thread_list);
        stateView = findViewById(R.id.state_view);
        stateTitle = findViewById(R.id.state_title);
        stateMessage = findViewById(R.id.state_message);
        retryButton = findViewById(R.id.retry_button);
        newThreadButton = findViewById(R.id.new_thread_button);

        adapter = new ThreadAdapter();
        listView.setAdapter(adapter);
        listView.setOnItemClickListener((parent, view, position, id) -> {
            if (position >= 0 && position < threads.size()) {
                Models.ThreadSummary thread = threads.get(position);
                openChat(thread.id, thread.title, thread.cwd);
            }
        });

        ImageButton refreshButton = findViewById(R.id.refresh_button);
        refreshButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadThreads(false);
            }
        });

        retryButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                loadThreads(false);
            }
        });

        newThreadButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showNewThreadDialog();
            }
        });

        TextView menuButton = findViewById(R.id.menu_button);
        menuButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showMenu(v);
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (awaitingLogin || isFinishing() || isDestroyed()) {
            return;
        }
        loadThreads(false);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_LOGIN) {
            return;
        }
        awaitingLogin = false;
        if (resultCode == RESULT_OK) {
            loadThreads(false);
        } else {
            // The user backed out of the password prompt; the channel is unusable.
            finish();
        }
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

    // --- loading -------------------------------------------------------------

    private void loadThreads(boolean queueIfBusy) {
        if (destroyed) {
            return;
        }
        if (loading) {
            if (queueIfBusy) {
                reloadQueued = true;
            }
            return;
        }
        loading = true;
        progress.setVisibility(View.VISIBLE);
        final ApiClient client = api;
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject json = client.getJson("/m/api/threads?limit=50");
                    final List<Models.ThreadSummary> parsed = Models.parseThreads(json);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            loading = false;
                            progress.setVisibility(View.GONE);
                            showThreads(parsed);
                            runQueuedReload();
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
                            progress.setVisibility(View.GONE);
                            handleLoadError(e);
                            runQueuedReload();
                        }
                    });
                } catch (RuntimeException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) {
                                return;
                            }
                            loading = false;
                            progress.setVisibility(View.GONE);
                            showState(R.string.threads_error,
                                    getString(R.string.threads_error), true);
                            runQueuedReload();
                        }
                    });
                }
            }
        });
    }

    private void runQueuedReload() {
        if (reloadQueued && !destroyed && !awaitingLogin) {
            reloadQueued = false;
            loadThreads(false);
        } else {
            reloadQueued = false;
        }
    }

    private void showThreads(List<Models.ThreadSummary> parsed) {
        threads.clear();
        threads.addAll(parsed);
        adapter.notifyDataSetChanged();
        if (threads.isEmpty()) {
            showState(R.string.threads_empty, getString(R.string.threads_empty_hint), false);
        } else {
            hideState();
        }
    }

    private void handleLoadError(ApiClient.ApiException e) {
        if (e.status == 401) {
            openLogin();
            return;
        }
        String message;
        if (e.status == 503) {
            message = getString(R.string.chat_error_host);
        } else if (e.status == 0) {
            message = getString(R.string.chat_error_network);
        } else {
            message = e.getMessage();
            if (message == null || message.trim().isEmpty()) {
                message = getString(R.string.threads_error);
            }
        }
        showState(R.string.threads_error, message, true);
    }

    private void showState(int titleRes, String message, boolean showRetry) {
        stateView.setVisibility(View.VISIBLE);
        listView.setVisibility(View.GONE);
        stateTitle.setText(titleRes);
        stateMessage.setText(message == null ? "" : message);
        stateMessage.setVisibility(message == null || message.isEmpty() ? View.GONE : View.VISIBLE);
        retryButton.setVisibility(showRetry ? View.VISIBLE : View.GONE);
    }

    private void hideState() {
        stateView.setVisibility(View.GONE);
        listView.setVisibility(View.VISIBLE);
    }

    // --- navigation & menus --------------------------------------------------

    private void openLogin() {
        if (awaitingLogin || destroyed || isFinishing() || isDestroyed()) {
            return;
        }
        awaitingLogin = true;
        Intent intent = new Intent(this, LoginActivity.class);
        intent.putExtra(LoginActivity.EXTRA_NAME, channelName);
        intent.putExtra(LoginActivity.EXTRA_URL, channelUrl);
        startActivityForResult(intent, REQUEST_LOGIN);
    }

    private void openChat(String threadId, String threadTitle, String threadCwd) {
        Intent intent = new Intent(this, ChatActivity.class);
        intent.putExtra(ChatActivity.EXTRA_NAME, channelName);
        intent.putExtra(ChatActivity.EXTRA_URL, channelUrl);
        intent.putExtra(ChatActivity.EXTRA_THREAD_ID, threadId);
        intent.putExtra(ChatActivity.EXTRA_THREAD_TITLE, threadTitle == null ? "" : threadTitle);
        intent.putExtra(ChatActivity.EXTRA_THREAD_CWD, threadCwd == null ? "" : threadCwd);
        startActivity(intent);
    }

    private void showMenu(View anchor) {
        PopupMenu popup = new PopupMenu(this, anchor);
        Menu menu = popup.getMenu();
        menu.add(Menu.NONE, MENU_SETTINGS, Menu.NONE, R.string.menu_settings);
        menu.add(Menu.NONE, MENU_SWITCH_CHANNEL, Menu.NONE, R.string.menu_switch_channel);
        menu.add(Menu.NONE, MENU_LOGOUT, Menu.NONE, R.string.menu_logout);
        popup.setOnMenuItemClickListener(item -> {
            switch (item.getItemId()) {
                case MENU_SETTINGS:
                    openSettings();
                    return true;
                case MENU_SWITCH_CHANNEL:
                    showSwitchChannelDialog();
                    return true;
                case MENU_LOGOUT:
                    confirmLogout();
                    return true;
                default:
                    return false;
            }
        });
        popup.show();
    }

    private void openSettings() {
        SettingsDialog.show(this, api, exec, main, new SettingsDialog.Listener() {
            @Override
            public void onUnauthorized() {
                openLogin();
            }

            @Override
            public void onError(String message) {
                if (destroyed || isFinishing() || isDestroyed()) {
                    return;
                }
                String text = message == null || message.trim().isEmpty()
                        ? getString(R.string.settings_error) : message;
                Toast.makeText(ThreadListActivity.this, text, Toast.LENGTH_LONG).show();
            }

            @Override
            public void onChanged() {
                loadThreads(true);
            }
        });
    }

    private void showSwitchChannelDialog() {
        List<Channel> all = channelStore.loadChannels();
        final List<Channel> others = new ArrayList<>();
        for (Channel channel : all) {
            if (channel.url.equalsIgnoreCase(channelUrl)) {
                continue;
            }
            others.add(channel);
        }
        if (others.isEmpty()) {
            Toast.makeText(this, R.string.switch_channel_none, Toast.LENGTH_LONG).show();
            return;
        }
        final CharSequence[] labels = new CharSequence[others.size()];
        for (int i = 0; i < others.size(); i++) {
            labels[i] = others.get(i).name;
        }
        new AlertDialog.Builder(this)
                .setTitle(R.string.switch_channel_title)
                .setSingleChoiceItems(labels, -1, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        dialog.dismiss();
                        if (which < 0 || which >= others.size()) {
                            return;
                        }
                        switchToChannel(others.get(which));
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private void switchToChannel(Channel channel) {
        channelStore.setSelectedUrl(channel.url);
        Intent intent = new Intent(this, ThreadListActivity.class);
        intent.putExtra(EXTRA_NAME, channel.name);
        intent.putExtra(EXTRA_URL, channel.url);
        startActivity(intent);
        finish();
    }

    private void confirmLogout() {
        new AlertDialog.Builder(this)
                .setTitle(R.string.logout_confirm_title)
                .setMessage(R.string.logout_confirm_message)
                .setPositiveButton(R.string.menu_logout, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        logout();
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private void logout() {
        final ApiClient client = api;
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    client.logout();
                } catch (ApiClient.ApiException ignored) {
                    // Local cookies are cleared even when the server is unreachable.
                }
                // ApiClient.logout() already clears the jar; clear again defensively.
                new CookieStore(ThreadListActivity.this).clear(client.baseUrl());
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (destroyed || isFinishing() || isDestroyed()) {
                            return;
                        }
                        Toast.makeText(ThreadListActivity.this, R.string.logout_done,
                                Toast.LENGTH_SHORT).show();
                        // With auth enabled this comes back 401 and opens LoginActivity.
                        loadThreads(true);
                    }
                });
            }
        });
    }

    // --- new thread ----------------------------------------------------------

    private void showNewThreadDialog() {
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padH = dp(22);
        content.setPadding(padH, dp(8), padH, 0);

        TextView label = new TextView(this);
        label.setText(R.string.new_thread_cwd_label);
        label.setTextSize(13f);
        label.setTextColor(getColor(R.color.text_secondary));
        content.addView(label);

        final EditText cwdInput = new EditText(this);
        cwdInput.setHint(R.string.new_thread_cwd_hint);
        cwdInput.setSingleLine(true);
        cwdInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        cwdInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        cwdInput.setBackgroundResource(R.drawable.bg_input);
        cwdInput.setTextSize(16f);
        cwdInput.setTextColor(getColor(R.color.text_primary));
        cwdInput.setHintTextColor(getColor(R.color.text_secondary));
        int pv = dp(12);
        int ph = dp(14);
        cwdInput.setPadding(ph, pv, ph, pv);
        LinearLayout.LayoutParams inputLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        inputLp.topMargin = dp(8);
        content.addView(cwdInput, inputLp);

        final AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(R.string.new_thread_dialog_title)
                .setView(content)
                .setPositiveButton(R.string.new_thread_create, null)
                .setNegativeButton(R.string.cancel, null)
                .create();
        dialog.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override
            public void onShow(DialogInterface d) {
                if (dialog.getWindow() != null) {
                    dialog.getWindow().setSoftInputMode(
                            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
                }
                final Button create = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
                create.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        String cwd = cwdInput.getText().toString().trim();
                        if (!cwd.isEmpty() && !cwd.startsWith("/")) {
                            cwdInput.setError(getString(R.string.new_thread_error_cwd));
                            cwdInput.requestFocus();
                            return;
                        }
                        cwdInput.setError(null);
                        create.setEnabled(false);
                        create.setText(R.string.new_thread_creating);
                        cwdInput.setEnabled(false);
                        createThread(dialog, create, cwdInput, cwd);
                    }
                });
            }
        });
        dialog.show();
    }

    private void createThread(final AlertDialog dialog, final Button create,
                              final EditText cwdInput, final String cwd) {
        final ApiClient client = api;
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject body = new JSONObject();
                    if (!cwd.isEmpty()) {
                        try {
                            body.put("cwd", cwd);
                        } catch (JSONException ignored) {
                            // only a plain string is put
                        }
                    }
                    JSONObject result = client.postJson("/m/api/threads", body);
                    final String threadId = result.optString("threadId", "").trim();
                    if (threadId.isEmpty()) {
                        throw new ApiClient.ApiException(502, "missing_thread_id",
                                "服务器未返回会话 ID");
                    }
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            dialog.dismiss();
                            openChat(threadId, getString(R.string.new_thread_dialog_title), cwd);
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            if (e.status == 401) {
                                dialog.dismiss();
                                openLogin();
                                return;
                            }
                            create.setEnabled(true);
                            create.setText(R.string.new_thread_create);
                            cwdInput.setEnabled(true);
                            Toast.makeText(ThreadListActivity.this, describeError(e),
                                    Toast.LENGTH_LONG).show();
                        }
                    });
                } catch (RuntimeException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed || isFinishing() || isDestroyed()) {
                                return;
                            }
                            create.setEnabled(true);
                            create.setText(R.string.new_thread_create);
                            cwdInput.setEnabled(true);
                            Toast.makeText(ThreadListActivity.this,
                                    R.string.threads_error, Toast.LENGTH_LONG).show();
                        }
                    });
                }
            }
        });
    }

    private String describeError(ApiClient.ApiException e) {
        if (e.status == 503) {
            return getString(R.string.chat_error_host);
        }
        if (e.status == 0) {
            return getString(R.string.chat_error_network);
        }
        String message = e.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return getString(R.string.threads_error);
        }
        return message;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // --- adapter -------------------------------------------------------------

    private static final class ThreadHolder {
        TextView title;
        TextView preview;
        TextView cwd;
        TextView meta;
    }

    private final class ThreadAdapter extends BaseAdapter {
        @Override
        public int getCount() {
            return threads.size();
        }

        @Override
        public Object getItem(int position) {
            return threads.get(position);
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            ThreadHolder holder;
            if (convertView == null) {
                convertView = LayoutInflater.from(ThreadListActivity.this)
                        .inflate(R.layout.item_thread, parent, false);
                holder = new ThreadHolder();
                holder.title = convertView.findViewById(R.id.thread_title);
                holder.preview = convertView.findViewById(R.id.thread_preview);
                holder.cwd = convertView.findViewById(R.id.thread_cwd);
                holder.meta = convertView.findViewById(R.id.thread_meta);
                convertView.setTag(holder);
            } else {
                holder = (ThreadHolder) convertView.getTag();
            }
            Models.ThreadSummary thread = threads.get(position);
            holder.title.setText(thread.title);
            if (thread.preview == null || thread.preview.isEmpty()) {
                holder.preview.setVisibility(View.GONE);
            } else {
                holder.preview.setVisibility(View.VISIBLE);
                holder.preview.setText(thread.preview);
            }
            if (thread.cwd == null || thread.cwd.isEmpty()) {
                holder.cwd.setVisibility(View.GONE);
            } else {
                holder.cwd.setVisibility(View.VISIBLE);
                holder.cwd.setText(getString(R.string.thread_cwd_format, thread.cwd));
            }
            if (thread.updatedAt > 0L) {
                holder.meta.setVisibility(View.VISIBLE);
                holder.meta.setText(DateUtils.getRelativeTimeSpanString(
                        thread.updatedAt, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS));
            } else {
                holder.meta.setVisibility(View.GONE);
            }
            return convertView;
        }
    }
}
