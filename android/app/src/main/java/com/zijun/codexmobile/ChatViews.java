package com.zijun.codexmobile;

import android.app.Activity;
import android.content.res.Resources;
import android.graphics.Typeface;
import android.text.InputType;
import android.text.method.LinkMovementMethod;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Builds the native chat views: message bubbles and approval/question cards.
 * No layout inflation is needed for message rows, which keeps the list of
 * views independent from any web content.
 */
final class ChatViews {
    private ChatViews() {
    }

    interface ApprovalListener {
        void onSubmit(Models.Approval approval, String decision, String text, View card);
    }

    static final class Bubble {
        final LinearLayout container;
        final TextView who;
        final TextView body;

        Bubble(LinearLayout container, TextView who, TextView body) {
            this.container = container;
            this.who = who;
            this.body = body;
        }
    }

    private static int dp(Activity activity, float value) {
        Resources resources = activity.getResources();
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value,
                resources.getDisplayMetrics());
    }

    static View userMessage(Activity activity, String text) {
        LinearLayout row = new LinearLayout(activity);
        row.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        row.setGravity(Gravity.END);
        row.setPadding(0, dp(activity, 4), 0, dp(activity, 4));

        TextView bubble = new TextView(activity);
        bubble.setText(text);
        bubble.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        bubble.setTextColor(activity.getColor(R.color.text_primary));
        bubble.setBackgroundResource(R.drawable.bg_bubble_user);
        bubble.setPadding(dp(activity, 12), dp(activity, 9), dp(activity, 12), dp(activity, 9));
        bubble.setMaxWidth((int) (activity.getResources().getDisplayMetrics().widthPixels * 0.85f));
        bubble.setTextIsSelectable(true);
        row.addView(bubble);
        return row;
    }

    static Bubble assistantMessage(Activity activity, boolean streaming) {
        LinearLayout column = new LinearLayout(activity);
        column.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(0, dp(activity, 5), 0, dp(activity, 5));

        TextView who = new TextView(activity);
        who.setText(streaming
                ? "CODEX · " + activity.getString(R.string.chat_generating)
                : "CODEX");
        who.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        who.setTextColor(activity.getColor(R.color.text_secondary));
        who.setLetterSpacing(0.05f);
        who.setTypeface(Typeface.DEFAULT_BOLD);
        who.setPadding(dp(activity, 4), 0, dp(activity, 4), dp(activity, 4));
        column.addView(who);

        TextView body = new TextView(activity);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        body.setTextColor(activity.getColor(R.color.text_primary));
        body.setBackgroundResource(R.drawable.bg_bubble_assistant);
        body.setPadding(dp(activity, 12), dp(activity, 10), dp(activity, 12), dp(activity, 10));
        body.setLineSpacing(0, 1.15f);
        body.setMovementMethod(LinkMovementMethod.getInstance());
        body.setLinkTextColor(activity.getColor(R.color.accent));
        body.setTextIsSelectable(true);
        column.addView(body);
        return new Bubble(column, who, body);
    }

    static View systemMessage(Activity activity, String text) {
        TextView view = new TextView(activity);
        view.setText(text);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        view.setTextColor(activity.getColor(R.color.text_secondary));
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(activity, 8), dp(activity, 6), dp(activity, 8), dp(activity, 6));
        view.setLayoutParams(new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return view;
    }

    static View approvalCard(Activity activity, final Models.Approval approval,
                             final ApprovalListener listener) {
        final boolean isQuestion = approval.isQuestion();
        LinearLayout card = new LinearLayout(activity);
        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        cardParams.setMargins(0, dp(activity, 6), 0, dp(activity, 8));
        card.setLayoutParams(cardParams);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.bg_card);
        card.setPadding(dp(activity, 14), dp(activity, 12), dp(activity, 14), dp(activity, 12));

        TextView kicker = new TextView(activity);
        kicker.setText(isQuestion ? R.string.question_kicker : R.string.approval_kicker);
        kicker.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        kicker.setTextColor(activity.getColor(R.color.accent));
        kicker.setTypeface(Typeface.DEFAULT_BOLD);
        kicker.setLetterSpacing(0.05f);
        card.addView(kicker);

        TextView title = new TextView(activity);
        title.setText(approvalTitle(activity, approval));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        title.setTextColor(activity.getColor(R.color.text_primary));
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setPadding(0, dp(activity, 3), 0, 0);
        card.addView(title);

        if (!approval.command.isEmpty()) {
            TextView command = new TextView(activity);
            command.setText(approval.command);
            command.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            command.setTextColor(activity.getColor(R.color.text_primary));
            command.setTypeface(Typeface.MONOSPACE);
            command.setBackgroundResource(R.drawable.bg_input);
            command.setPadding(dp(activity, 10), dp(activity, 8), dp(activity, 10), dp(activity, 8));
            LinearLayout.LayoutParams commandParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            commandParams.setMargins(0, dp(activity, 8), 0, 0);
            command.setLayoutParams(commandParams);
            card.addView(command);
        }
        if (!approval.reason.isEmpty()) {
            TextView reason = new TextView(activity);
            reason.setText(approval.reason);
            reason.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            reason.setTextColor(activity.getColor(R.color.text_secondary));
            reason.setPadding(0, dp(activity, 6), 0, 0);
            card.addView(reason);
        }

        final EditText answerInput;
        final String[] selected = new String[Math.max(approval.questions.size(), 1)];
        final List<List<TextView>> optionViews = new ArrayList<>();

        if (isQuestion) {
            for (int qIndex = 0; qIndex < approval.questions.size(); qIndex++) {
                final Models.Question question = approval.questions.get(qIndex);
                final int index = qIndex;
                if (!question.text.isEmpty()) {
                    TextView questionView = new TextView(activity);
                    questionView.setText(question.text);
                    questionView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    questionView.setTextColor(activity.getColor(R.color.text_primary));
                    questionView.setLineSpacing(0, 1.1f);
                    questionView.setPadding(0, dp(activity, 8), 0, dp(activity, 2));
                    card.addView(questionView);
                }
                final List<TextView> views = new ArrayList<>();
                optionViews.add(views);
                for (final String optionLabel : question.options) {
                    final TextView option = new TextView(activity);
                    option.setText(optionLabel);
                    option.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
                    option.setTextColor(activity.getColor(R.color.accent));
                    option.setBackgroundResource(R.drawable.bg_button_secondary);
                    option.setPadding(dp(activity, 12), dp(activity, 9), dp(activity, 12), dp(activity, 9));
                    LinearLayout.LayoutParams optionParams = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT,
                            LinearLayout.LayoutParams.WRAP_CONTENT);
                    optionParams.setMargins(0, dp(activity, 4), 0, 0);
                    option.setLayoutParams(optionParams);
                    option.setOnClickListener(new View.OnClickListener() {
                        @Override
                        public void onClick(View v) {
                            if (!v.isEnabled()) {
                                return;
                            }
                            selected[index] = optionLabel;
                            for (TextView other : views) {
                                boolean active = other == option;
                                other.setBackgroundResource(active
                                        ? R.drawable.bg_button_primary
                                        : R.drawable.bg_button_secondary);
                                other.setTextColor(activity.getColor(active
                                        ? R.color.white : R.color.accent));
                            }
                        }
                    });
                    views.add(option);
                    card.addView(option);
                }
            }
        }

        if (isQuestion) {
            answerInput = new EditText(activity);
            answerInput.setHint(R.string.question_answer_hint);
            answerInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            answerInput.setTextColor(activity.getColor(R.color.text_primary));
            answerInput.setHintTextColor(activity.getColor(R.color.text_secondary));
            answerInput.setBackgroundResource(R.drawable.bg_input);
            answerInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            answerInput.setPadding(dp(activity, 12), dp(activity, 9), dp(activity, 12), dp(activity, 9));
            answerInput.setMaxLines(4);
            LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            inputParams.setMargins(0, dp(activity, 8), 0, 0);
            answerInput.setLayoutParams(inputParams);
            card.addView(answerInput);
        } else {
            answerInput = null;
        }

        LinearLayout actions = new LinearLayout(activity);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        actions.setGravity(Gravity.END);
        LinearLayout.LayoutParams actionsParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        actionsParams.setMargins(0, dp(activity, 10), 0, 0);
        actions.setLayoutParams(actionsParams);

        if (isQuestion) {
            Button skip = new Button(activity, null, 0, R.style.SecondaryButton);
            skip.setText(R.string.question_skip);
            skip.setAllCaps(false);
            skip.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    listener.onSubmit(approval, "reject", "", card);
                }
            });
            actions.addView(skip, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, dp(activity, 44)));

            Button submit = new Button(activity, null, 0, R.style.PrimaryButton);
            submit.setText(R.string.question_submit);
            submit.setAllCaps(false);
            LinearLayout.LayoutParams submitParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, dp(activity, 44));
            submitParams.setMargins(dp(activity, 8), 0, 0, 0);
            submit.setLayoutParams(submitParams);
            submit.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    String text = answerInput == null ? "" : answerInput.getText().toString().trim();
                    if (text.isEmpty()) {
                        for (int i = 0; i < selected.length; i++) {
                            if (selected[i] != null && !selected[i].isEmpty()) {
                                text = selected[i];
                                break;
                            }
                        }
                    }
                    if (text.isEmpty()) {
                        android.widget.Toast.makeText(activity,
                                R.string.question_answer_required, android.widget.Toast.LENGTH_SHORT).show();
                        return;
                    }
                    listener.onSubmit(approval, "approve", text, card);
                }
            });
            actions.addView(submit);
        } else {
            Button deny = new Button(activity, null, 0, R.style.SecondaryButton);
            deny.setText(R.string.approval_deny);
            deny.setAllCaps(false);
            deny.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    listener.onSubmit(approval, "reject", "", card);
                }
            });
            actions.addView(deny, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, dp(activity, 44)));

            Button approve = new Button(activity, null, 0, R.style.PrimaryButton);
            approve.setText(R.string.approval_approve);
            approve.setAllCaps(false);
            LinearLayout.LayoutParams approveParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, dp(activity, 44));
            approveParams.setMargins(dp(activity, 8), 0, 0, 0);
            approve.setLayoutParams(approveParams);
            approve.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    listener.onSubmit(approval, "approve", "", card);
                }
            });
            actions.addView(approve);
        }
        card.addView(actions);
        return card;
    }

    private static String approvalTitle(Activity activity, Models.Approval approval) {
        String title = approval.title == null ? "" : approval.title.trim();
        if (!title.isEmpty() && !"需要你的回答".equals(title)) {
            return title;
        }
        String kind = approval.kind == null ? "" : approval.kind.toLowerCase(Locale.ROOT);
        switch (kind) {
            case "command":
                return activity.getString(R.string.approval_command_title);
            case "filechange":
                return activity.getString(R.string.approval_kind_filechange);
            case "permissions":
                return activity.getString(R.string.approval_kind_permissions);
            case "userinput":
                return activity.getString(R.string.question_kicker);
            default:
                return activity.getString(R.string.approval_unknown_title);
        }
    }
}
