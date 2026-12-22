package demo.building360.intelligence;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;

/** Android starts this for an incoming message, also when the app is closed. It runs in the background for a few seconds. */
public class PushService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> d = message.getData();
        String tag = PushRules.tag(d.get("tag")), title = PushRules.text(d.get("title"), 100);
        if (tag == null || title.isEmpty()) return;
        if (!PushStore.show(this, title, PushRules.text(d.get("body"), 500), tag, PushRules.link(d.get("url")), "1".equals(d.get("urgent")))) return;
        String ack = PushRules.ack(d.get("ack"), getString(R.string.b360_server));
        if (ack != null) confirm(ack);
    }

    @Override
    public void onNewToken(String token) {
        PushPlugin.tokenChanged(); // an open app tells the server; a closed app does it after the next sign-in
    }

    /** Tells the server that the message arrived. The random id in the address gives access to nothing. */
    private static void confirm(String address) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(address).openConnection();
            c.setRequestMethod("POST");
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(4000);
            c.setReadTimeout(4000);
            c.setFixedLengthStreamingMode(0);
            c.setDoOutput(true);
            c.getResponseCode();
        } catch (Exception e) {
            // Only the statistics miss one arrival.
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
