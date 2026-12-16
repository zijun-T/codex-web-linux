package com.zijun.codexmobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Small data classes and JSON parsers for the /m/api responses. */
final class Models {
    private Models() {
    }

    static final class ThreadSummary {
        String id = "";
        String title = "未命名会话";
        String preview = "";
        String cwd = "";
        long updatedAt = 0L;
    }

    static final class Message {
        String id = "";
        String role = "assistant";
        String text = "";
    }

    static final class Question {
        String text = "";
        List<String> options = new ArrayList<>();
    }

    static final class Approval {
        String id = "";
        String kind = "";
        String title = "";
        String command = "";
        String reason = "";
        List<Question> questions = new ArrayList<>();

        boolean isQuestion() {
            return "userinput".equals(kind.toLowerCase(java.util.Locale.ROOT))
                    || (command.isEmpty() && !questions.isEmpty());
        }
    }

    static final class ThreadDetail {
        String id = "";
        String title = "";
        String cwd = "";
        List<Message> messages = new ArrayList<>();
        List<Approval> pending = new ArrayList<>();
    }

    static final class ModelChoice {
        String id = "";
        String label = "";
        List<String> efforts = new ArrayList<>();
    }

    static final class ModelList {
        List<ModelChoice> models = new ArrayList<>();
        String currentModel = "";
        String currentEffort = "";
    }

    static List<ThreadSummary> parseThreads(JSONObject json) {
        List<ThreadSummary> out = new ArrayList<>();
        JSONArray array = json == null ? null : json.optJSONArray("threads");
        if (array == null) {
            return out;
        }
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) {
                continue;
            }
            String id = item.optString("id", "");
            if (id.isEmpty()) {
                continue;
            }
            ThreadSummary thread = new ThreadSummary();
            thread.id = id;
            String title = item.optString("title", "").trim();
            if (title.isEmpty()) {
                title = item.optString("name", "").trim();
            }
            if (title.isEmpty()) {
                title = item.optString("preview", "").trim();
            }
            thread.title = title.isEmpty() ? "未命名会话" : title;
            thread.preview = item.optString("preview", "").trim();
            if (thread.preview.equals(thread.title)) {
                thread.preview = "";
            }
            thread.updatedAt = millis(item,
                    item.optLong("updatedAt", 0L), item.optLong("recencyAt", 0L),
                    item.optLong("createdAt", 0L));
            thread.cwd = item.optString("cwd", "").trim();
            out.add(thread);
        }
        // /m/api/threads is sorted by the server too; keep the client resilient
        // and show the most recently active conversations first.
        out.sort((a, b) -> Long.compare(b.updatedAt, a.updatedAt));
        return out;
    }

    static ThreadDetail parseThreadDetail(JSONObject json) {
        ThreadDetail detail = new ThreadDetail();
        if (json == null) {
            return detail;
        }
        JSONObject thread = json.optJSONObject("thread");
        if (thread == null) {
            thread = new JSONObject();
        }
        detail.id = json.optString("threadId", thread.optString("id", ""));
        String title = thread.optString("title", "").trim();
        if (title.isEmpty()) {
            title = thread.optString("name", "").trim();
        }
        detail.title = title;
        String cwd = thread.optString("cwd", "").trim();
        if (cwd.isEmpty()) {
            cwd = json.optString("cwd", "").trim();
        }
        detail.cwd = cwd;

        JSONArray messages = json.optJSONArray("messages");
        if (messages == null) {
            messages = thread.optJSONArray("messages");
        }
        if (messages != null) {
            for (int i = 0; i < messages.length(); i++) {
                JSONObject item = messages.optJSONObject(i);
                if (item == null) {
                    continue;
                }
                String text = item.optString("text", "");
                if (text.isEmpty()) {
                    continue;
                }
                Message message = new Message();
                message.id = item.optString("id", "");
                message.role = item.optString("role", "assistant");
                message.text = text;
                detail.messages.add(message);
            }
        }

        JSONArray pending = json.optJSONArray("pending");
        if (pending == null) {
            pending = thread.optJSONArray("pendingApprovals");
        }
        if (pending == null) {
            pending = thread.optJSONArray("pending");
        }
        if (pending != null) {
            for (int i = 0; i < pending.length(); i++) {
                JSONObject item = pending.optJSONObject(i);
                if (item == null) {
                    continue;
                }
                String state = item.optString("state", "pending");
                if ("resolved".equalsIgnoreCase(state)) {
                    continue;
                }
                Approval approval = parseApproval(item);
                if (!approval.id.isEmpty()) {
                    detail.pending.add(approval);
                }
            }
        }
        return detail;
    }

    static Approval parseApproval(JSONObject item) {
        Approval approval = new Approval();
        if (item == null) {
            return approval;
        }
        JSONObject nested = item.optJSONObject("approval");
        if (nested == null) {
            nested = new JSONObject();
        }
        approval.id = firstNonEmpty(item.optString("id", ""), nested.optString("id", ""));
        approval.kind = firstNonEmpty(item.optString("kind", ""), nested.optString("kind", ""));
        approval.title = firstNonEmpty(item.optString("title", ""), nested.optString("title", ""));
        JSONObject commandSource = item.has("command") ? item : nested;
        approval.command = commandText(commandSource.opt("command"));
        approval.reason = firstNonEmpty(item.optString("reason", ""), nested.optString("reason", ""));

        JSONArray questions = item.optJSONArray("questions");
        if (questions == null) {
            questions = nested.optJSONArray("questions");
        }
        if (questions != null) {
            for (int i = 0; i < questions.length(); i++) {
                JSONObject q = questions.optJSONObject(i);
                if (q == null) {
                    continue;
                }
                Question question = new Question();
                question.text = firstNonEmpty(q.optString("question", ""),
                        firstNonEmpty(q.optString("prompt", ""), q.optString("text", "")));
                JSONArray options = q.optJSONArray("options");
                if (options != null) {
                    for (int j = 0; j < options.length(); j++) {
                        Object option = options.opt(j);
                        String label = optionLabel(option);
                        if (!label.isEmpty()) {
                            question.options.add(label);
                        }
                    }
                }
                if (!question.text.isEmpty() || !question.options.isEmpty()) {
                    approval.questions.add(question);
                }
            }
        }
        if (approval.questions.isEmpty()) {
            String questionText = firstNonEmpty(item.optString("question", ""),
                    firstNonEmpty(item.optString("prompt", ""), item.optString("text", "")));
            JSONArray options = item.optJSONArray("options");
            if (!questionText.isEmpty() || (options != null && options.length() > 0)) {
                Question question = new Question();
                question.text = questionText;
                if (options != null) {
                    for (int j = 0; j < options.length(); j++) {
                        String label = optionLabel(options.opt(j));
                        if (!label.isEmpty()) {
                            question.options.add(label);
                        }
                    }
                }
                approval.questions.add(question);
            }
        }
        return approval;
    }

    static ModelList parseModels(JSONObject json) {
        ModelList result = new ModelList();
        if (json == null) {
            return result;
        }
        JSONObject current = json.optJSONObject("current");
        if (current != null) {
            result.currentModel = current.optString("model", "");
            result.currentEffort = current.optString("effort", "");
        }
        JSONArray array = json.optJSONArray("models");
        if (array == null) {
            return result;
        }
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) {
                continue;
            }
            String id = firstNonEmpty(item.optString("id", ""), item.optString("model", ""));
            if (id.isEmpty()) {
                continue;
            }
            boolean hidden = item.optBoolean("hidden", false);
            if (hidden && !id.equals(result.currentModel)) {
                continue;
            }
            ModelChoice choice = new ModelChoice();
            choice.id = id;
            choice.label = firstNonEmpty(item.optString("displayName", ""),
                    firstNonEmpty(item.optString("label", ""),
                            firstNonEmpty(item.optString("name", ""), id)));
            Set<String> efforts = new LinkedHashSet<>();
            JSONArray effortArray = item.optJSONArray("efforts");
            if (effortArray != null) {
                for (int j = 0; j < effortArray.length(); j++) {
                    String value = effortArray.optString(j, "").trim();
                    if (!value.isEmpty()) {
                        efforts.add(value);
                    }
                }
            }
            if (efforts.isEmpty()) {
                JSONArray supported = item.optJSONArray("supportedReasoningEfforts");
                if (supported != null) {
                    for (int j = 0; j < supported.length(); j++) {
                        JSONObject effort = supported.optJSONObject(j);
                        String value = effort == null ? "" : effort.optString("reasoningEffort", "");
                        if (!value.isEmpty()) {
                            efforts.add(value);
                        }
                    }
                }
            }
            choice.efforts.addAll(efforts);
            result.models.add(choice);
        }
        return result;
    }

    private static String optionLabel(Object option) {
        if (option == null) {
            return "";
        }
        if (option instanceof String) {
            return ((String) option).trim();
        }
        if (option instanceof JSONObject) {
            JSONObject object = (JSONObject) option;
            return firstNonEmpty(object.optString("label", ""),
                    firstNonEmpty(object.optString("name", ""),
                            firstNonEmpty(object.optString("text", ""),
                                    firstNonEmpty(object.optString("value", ""),
                                            object.optString("title", "")))));
        }
        return String.valueOf(option).trim();
    }

    private static String commandText(Object value) {
        if (value instanceof String) {
            return (String) value;
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < array.length(); i++) {
                String part = array.optString(i, "");
                if (!part.isEmpty()) {
                    if (builder.length() > 0) {
                        builder.append(' ');
                    }
                    builder.append(part);
                }
            }
            return builder.toString();
        }
        return "";
    }

    private static String firstNonEmpty(String first, String second) {
        if (first != null && !first.isEmpty()) {
            return first;
        }
        return second == null ? "" : second;
    }

    private static long millis(JSONObject item, long... candidates) {
        long value = 0L;
        for (long candidate : candidates) {
            if (candidate > 0L) {
                value = candidate;
                break;
            }
        }
        if (value > 0L && value < 100000000000L) {
            // The app-server sometimes reports seconds; the API normally uses ms.
            value *= 1000L;
        }
        return value;
    }
}
