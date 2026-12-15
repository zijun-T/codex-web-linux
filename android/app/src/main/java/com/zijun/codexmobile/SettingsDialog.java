package com.zijun.codexmobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.os.Handler;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;

/**
 * Model / reasoning effort picker backed by GET /m/api/models and
 * POST /m/api/settings. All callbacks are delivered on the main thread; callers
 * keep ownership of the executor so this dialog never blocks the UI thread.
 */
final class SettingsDialog {
    interface Listener {
        void onUnauthorized();

        void onError(String message);

        void onChanged();
    }

    private SettingsDialog() {
    }

    static void show(final Activity activity, final ApiClient api, final ExecutorService exec,
                     final Handler main, final Listener callback) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            return;
        }
        Toast.makeText(activity, R.string.settings_loading, Toast.LENGTH_SHORT).show();
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject json = api.getJson("/m/api/models");
                    final Models.ModelList list = Models.parseModels(json);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            if (list.models.isEmpty()) {
                                Toast.makeText(activity, R.string.settings_no_models,
                                        Toast.LENGTH_LONG).show();
                                return;
                            }
                            showModelPicker(activity, api, exec, main, callback, list);
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            if (e.status == 401) {
                                callback.onUnauthorized();
                            } else {
                                callback.onError(errorMessage(activity, e));
                            }
                        }
                    });
                } catch (RuntimeException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            callback.onError(activity.getString(R.string.settings_error));
                        }
                    });
                }
            }
        });
    }

    private static void showModelPicker(final Activity activity, final ApiClient api,
                                        final ExecutorService exec, final Handler main,
                                        final Listener callback, final Models.ModelList list) {
        final List<Models.ModelChoice> models = list.models;
        final String[] labels = new String[models.size()];
        int checked = -1;
        for (int i = 0; i < models.size(); i++) {
            Models.ModelChoice choice = models.get(i);
            labels[i] = choice.label == null || choice.label.isEmpty() ? choice.id : choice.label;
            if (choice.id.equals(list.currentModel)) {
                checked = i;
            }
        }
        new AlertDialog.Builder(activity)
                .setTitle(R.string.settings_title)
                .setSingleChoiceItems(labels, checked, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        dialog.dismiss();
                        if (which < 0 || which >= models.size()) {
                            return;
                        }
                        Models.ModelChoice choice = models.get(which);
                        if (choice.efforts.isEmpty()) {
                            saveSettings(activity, api, exec, main, callback, choice.id, "");
                        } else {
                            showEffortPicker(activity, api, exec, main, callback, choice,
                                    list.currentEffort);
                        }
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private static void showEffortPicker(final Activity activity, final ApiClient api,
                                         final ExecutorService exec, final Handler main,
                                         final Listener callback, final Models.ModelChoice choice,
                                         String currentEffort) {
        final List<String> efforts = choice.efforts;
        final String[] labels = efforts.toArray(new String[0]);
        int checked = currentEffort == null ? -1 : efforts.indexOf(currentEffort);
        new AlertDialog.Builder(activity)
                .setTitle(R.string.settings_effort_title)
                .setSingleChoiceItems(labels, checked, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        dialog.dismiss();
                        if (which < 0 || which >= efforts.size()) {
                            return;
                        }
                        saveSettings(activity, api, exec, main, callback, choice.id,
                                efforts.get(which));
                    }
                })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }

    private static void saveSettings(final Activity activity, final ApiClient api,
                                     final ExecutorService exec, final Handler main,
                                     final Listener callback, final String model,
                                     final String effort) {
        if (api == null || exec == null) {
            return;
        }
        final JSONObject body = new JSONObject();
        try {
            body.put("model", model);
            if (effort != null && !effort.isEmpty()) {
                body.put("effort", effort);
            }
        } catch (JSONException ignored) {
            // non-null string values only
        }
        exec.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    api.postJson("/m/api/settings", body);
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            Toast.makeText(activity, R.string.settings_saved,
                                    Toast.LENGTH_SHORT).show();
                            callback.onChanged();
                        }
                    });
                } catch (final ApiClient.ApiException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            if (e.status == 401) {
                                callback.onUnauthorized();
                            } else {
                                callback.onError(errorMessage(activity, e));
                            }
                        }
                    });
                } catch (RuntimeException e) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                return;
                            }
                            callback.onError(activity.getString(R.string.settings_save_failed));
                        }
                    });
                }
            }
        });
    }

    private static String errorMessage(Activity activity, ApiClient.ApiException e) {
        if (e.status == 503) {
            return activity.getString(R.string.chat_error_host);
        }
        if (e.status == 0) {
            return activity.getString(R.string.chat_error_network);
        }
        String message = e.getMessage();
        if (message == null || message.trim().isEmpty()) {
            return activity.getString(R.string.settings_error);
        }
        return message;
    }
}
