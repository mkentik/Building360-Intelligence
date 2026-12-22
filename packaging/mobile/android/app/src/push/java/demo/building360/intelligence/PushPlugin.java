package demo.building360.intelligence;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.lang.ref.WeakReference;
import java.util.HashSet;
import java.util.Set;

/** The bridge between apps/web/src/push.ts (interface NativePush) and Firebase Cloud Messaging. */
@CapacitorPlugin(name = "B360Push", permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) })
public class PushPlugin extends Plugin {
    private static WeakReference<PushPlugin> live = new WeakReference<>(null);
    private String link;

    @Override
    public void load() {
        live = new WeakReference<>(this);
        keep(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (keep(intent)) notifyListeners("link", new JSObject());
    }

    static void tokenChanged() {
        PushPlugin p = live.get();
        if (p != null) p.notifyListeners("token", new JSObject());
    }

    /** Other apps can start this activity too, so the link is checked again. It opens a screen; it never does anything. */
    private boolean keep(Intent intent) {
        String x = intent == null ? null : PushRules.link(intent.getStringExtra(PushStore.LINK));
        if (x == null) return false;
        intent.removeExtra(PushStore.LINK); // turning the phone must not open it again
        link = x;
        return true;
    }

    /** False in a package that was built without the owner's google-services.json. */
    private boolean configured() {
        return !FirebaseApp.getApps(getContext()).isEmpty();
    }

    private boolean denied() {
        return Build.VERSION.SDK_INT >= 33 ? getPermissionState("notifications") == PermissionState.DENIED : !PushStore.manager(getContext()).areNotificationsEnabled();
    }

    @PluginMethod
    public void state(PluginCall call) {
        boolean on = PushStore.on(getContext()) && PushStore.manager(getContext()).areNotificationsEnabled();
        call.resolve(new JSObject().put("configured", configured()).put("on", on).put("denied", denied()));
    }

    @PluginMethod
    public void register(PluginCall call) {
        if (!configured()) call.resolve(answer(null, false));
        else if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) requestPermissionForAlias("notifications", call, "asked");
        else fetch(call);
    }

    @PermissionCallback
    private void asked(PluginCall call) {
        if (getPermissionState("notifications") == PermissionState.GRANTED) fetch(call);
        else call.resolve(answer(null, true));
    }

    private void fetch(PluginCall call) {
        if (!PushStore.manager(getContext()).areNotificationsEnabled()) {
            call.resolve(answer(null, true));
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> {
            if (!t.isSuccessful() || t.getResult() == null) {
                call.reject("Google gave no address for this device", "UNAVAILABLE");
                return;
            }
            PushStore.set(getContext(), true);
            call.resolve(answer(t.getResult(), false));
        });
    }

    @PluginMethod
    public void token(PluginCall call) {
        if (!configured() || !PushStore.on(getContext())) {
            call.resolve(answer(null, false));
            return;
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> call.resolve(answer(t.isSuccessful() ? t.getResult() : null, false)));
    }

    /** "Off" is stored first. Deleting the address at Google can fail without a connection; messages are dropped here in any case. */
    @PluginMethod
    public void unregister(PluginCall call) {
        PushStore.set(getContext(), false);
        PushStore.manager(getContext()).cancelAll();
        if (!configured()) call.resolve(answer(null, false));
        else FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener(t -> call.resolve(answer(null, false)));
    }

    /** Takes away notifications of things that were read. */
    @PluginMethod
    public void tidy(PluginCall call) {
        Set<Long> unread = new HashSet<>();
        JSArray list = call.getArray("unread", new JSArray());
        for (int i = 0; i < list.length(); i++) unread.add(list.optLong(i));
        NotificationManager m = PushStore.manager(getContext());
        for (StatusBarNotification n : m.getActiveNotifications()) if (PushRules.stale(n.getTag(), unread)) m.cancel(n.getTag(), n.getId());
        call.resolve();
    }

    @PluginMethod
    public void takeLink(PluginCall call) {
        String x = link;
        link = null;
        call.resolve(new JSObject().put("url", x == null ? JSObject.NULL : x));
    }

    private static JSObject answer(String token, boolean denied) {
        return new JSObject().put("token", token == null ? JSObject.NULL : token).put("denied", denied);
    }
}
