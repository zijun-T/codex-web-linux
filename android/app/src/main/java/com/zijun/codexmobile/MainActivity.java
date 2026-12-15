package com.zijun.codexmobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ListView;

import java.util.ArrayList;
import java.util.List;

/**
 * Launcher screen: manage saved codex-web servers (channels) and open one.
 * Channels live in SharedPreferences via {@link ChannelStore}.
 */
public class MainActivity extends Activity implements ChannelAdapter.Listener {

    private ChannelStore store;
    private ChannelAdapter adapter;
    private List<Channel> channels = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        store = new ChannelStore(this);
        SystemBars.apply(this, findViewById(R.id.header), findViewById(R.id.root));

        ListView listView = findViewById(R.id.channel_list);
        View emptyView = findViewById(R.id.empty_view);
        adapter = new ChannelAdapter(this, this);
        listView.setAdapter(adapter);
        listView.setEmptyView(emptyView);
        listView.setOnItemClickListener((parent, view, position, id) -> {
            if (position >= 0 && position < channels.size()) {
                openChannel(channels.get(position));
            }
        });

        Button addButton = findViewById(R.id.add_channel);
        addButton.setOnClickListener(v -> showChannelDialog(-1));
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private void refresh() {
        channels = store.loadChannels();
        adapter.setSelectedUrl(store.getSelectedUrl());
        adapter.setItems(channels);
    }

    private void openChannel(Channel channel) {
        store.setSelectedUrl(channel.url);
        adapter.setSelectedUrl(channel.url);
        Intent intent = new Intent(this, ThreadListActivity.class);
        intent.putExtra(ThreadListActivity.EXTRA_NAME, channel.name);
        intent.putExtra(ThreadListActivity.EXTRA_URL, channel.url);
        startActivity(intent);
    }

    @Override
    public void onEdit(int position) {
        if (position >= 0 && position < channels.size()) {
            showChannelDialog(position);
        }
    }

    @Override
    public void onDelete(int position) {
        if (position < 0 || position >= channels.size()) {
            return;
        }
        final Channel channel = channels.get(position);
        new AlertDialog.Builder(this)
                .setTitle(R.string.delete_title)
                .setMessage(getString(R.string.delete_message, channel.name))
                .setPositiveButton(R.string.delete, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        deleteChannel(channel);
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private void deleteChannel(Channel channel) {
        List<Channel> updated = new ArrayList<>(channels);
        updated.remove(channel);
        if (channel.url.equals(store.getSelectedUrl())) {
            store.setSelectedUrl(null);
        }
        store.saveChannels(updated);
        refresh();
    }

    /**
     * Shows the add (index == -1) or edit dialog. Validation is wired to the
     * positive button explicitly so the dialog stays open on invalid input.
     */
    private void showChannelDialog(final int index) {
        final boolean editing = index >= 0 && index < channels.size();
        View content = LayoutInflater.from(this).inflate(R.layout.dialog_channel, null);
        final EditText nameEdit = content.findViewById(R.id.edit_name);
        final EditText urlEdit = content.findViewById(R.id.edit_url);
        if (editing) {
            Channel existing = channels.get(index);
            nameEdit.setText(existing.name);
            urlEdit.setText(existing.url);
        }

        final AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(editing ? R.string.dialog_edit_title : R.string.dialog_add_title)
                .setView(content)
                .setPositiveButton(R.string.save, null)
                .setNegativeButton(R.string.cancel, null)
                .create();
        dialog.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override
            public void onShow(DialogInterface d) {
                if (dialog.getWindow() != null) {
                    dialog.getWindow().setSoftInputMode(
                            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
                }
                Button save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
                save.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        saveChannelDialog(dialog, nameEdit, urlEdit, editing ? index : -1);
                    }
                });
            }
        });
        dialog.show();
    }

    private void saveChannelDialog(AlertDialog dialog, EditText nameEdit, EditText urlEdit,
                                   int editIndex) {
        String name = nameEdit.getText().toString().trim();
        String rawUrl = urlEdit.getText().toString().trim();
        if (name.isEmpty()) {
            nameEdit.setError(getString(R.string.error_name_required));
            nameEdit.requestFocus();
            return;
        }
        if (rawUrl.isEmpty()) {
            urlEdit.setError(getString(R.string.error_url_required));
            urlEdit.requestFocus();
            return;
        }
        String normalized;
        try {
            normalized = ChannelStore.normalizeBaseUrl(rawUrl);
        } catch (IllegalArgumentException e) {
            urlEdit.setError(getString(R.string.error_url_invalid));
            urlEdit.requestFocus();
            return;
        }
        for (int i = 0; i < channels.size(); i++) {
            if (i != editIndex && channels.get(i).url.equalsIgnoreCase(normalized)) {
                urlEdit.setError(getString(R.string.error_url_duplicate));
                urlEdit.requestFocus();
                return;
            }
        }

        List<Channel> updated = new ArrayList<>(channels);
        if (editIndex >= 0 && editIndex < updated.size()) {
            Channel old = updated.get(editIndex);
            updated.set(editIndex, new Channel(name, normalized));
            if (old.url.equals(store.getSelectedUrl())) {
                store.setSelectedUrl(normalized);
            }
        } else {
            updated.add(new Channel(name, normalized));
        }
        store.saveChannels(updated);
        dialog.dismiss();
        refresh();
    }
}
