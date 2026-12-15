package com.zijun.codexmobile;

import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.view.View;
import android.view.WindowInsets;

/**
 * Insets for Android 15+ where edge-to-edge is enforced for targetSdk 35 apps.
 * On older releases the decor still fits the system bars and these listeners
 * are not installed. The top bar grows into the status bar area (its background
 * fills behind the status icons) and the root keeps its content above the
 * navigation bar and the IME.
 */
final class SystemBars {
    private SystemBars() {
    }

    static void apply(Activity activity, final View topBar, final View root) {
        if (Build.VERSION.SDK_INT < 35) {
            return;
        }
        final int topBarBaseTop = topBar.getPaddingTop();
        final int rootBaseBottom = root.getPaddingBottom();
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                int bottom = Math.max(bars.bottom, ime.bottom);
                topBar.setPadding(
                        topBar.getPaddingLeft(),
                        topBarBaseTop + bars.top,
                        topBar.getPaddingRight(),
                        topBar.getPaddingBottom());
                view.setPadding(
                        view.getPaddingLeft(),
                        view.getPaddingTop(),
                        view.getPaddingRight(),
                        rootBaseBottom + bottom);
                return insets;
            }
        });
        root.requestApplyInsets();
    }
}
