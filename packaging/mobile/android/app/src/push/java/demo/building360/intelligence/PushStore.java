package demo.building360.intelligence;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** Shows notifications and remembers whether this device wants them. It stores no text and no token. */
final class PushStore {
    static final String LINK = "b360.link";
    private static final String MESSAGES = "messages", URGENT = "urgent", ON = "on";

    private PushStore() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("b360push", Context.MODE_PRIVATE);
    }

    static boolean on(Context c) {
        return prefs(c).getBoolean(ON, false);
    }

    /** Written at once: a message that arrives right after the sign-out must already find "off". */
    static void set(Context c, boolean on) {
        prefs(c).edit().putBoolean(ON, on).commit();
    }

    static NotificationManager manager(Context c) {
        return c.getSystemService(NotificationManager.class);
    }

    private static Notification.Builder base(Context c, String channel) {
        return new Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_notify);
    }

    /** Returns false when the person does not want notifications on this device. */
    static boolean show(Context c, String title, String body, String tag, String link, boolean urgent) {
        NotificationManager m = manager(c);
        if (!on(c) || !m.areNotificationsEnabled()) return false;
        // Created here too: a message can arrive before the app was opened after an update.
        m.createNotificationChannel(new NotificationChannel(MESSAGES, c.getString(R.string.push_channel), NotificationManager.IMPORTANCE_DEFAULT));
        m.createNotificationChannel(new NotificationChannel(URGENT, c.getString(R.string.push_channel_urgent), NotificationManager.IMPORTANCE_HIGH));
        String channel = urgent ? URGENT : MESSAGES;
        Intent open = new Intent(c, MainActivity.class).setAction("b360.open." + tag).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (link != null) open.putExtra(LINK, link);
        PendingIntent tap = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        // What a locked phone shows when its owner hides private content: never the title or the text.
        Notification hidden = base(c, channel).setContentTitle(c.getString(R.string.app_name)).setContentText(c.getString(R.string.push_hidden)).build();
        Notification n = base(c, channel).setContentTitle(title).setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
            .setContentIntent(tap).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(hidden)
            .setCategory(urgent ? Notification.CATEGORY_ALARM : Notification.CATEGORY_MESSAGE).build();
        m.notify(tag, 1, n); // the same tag replaces the old one, so a repeated delivery shows once
        return true;
    }
}
