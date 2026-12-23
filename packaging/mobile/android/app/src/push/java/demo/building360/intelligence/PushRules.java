package demo.building360.intelligence;

import java.net.URI;
import java.util.Set;

/** Checks on the content of a push message. It comes from outside, so only known forms pass. No Android classes, so a plain unit test can run it. */
final class PushRules {
    private PushRules() {}

    /** The app opens only its own screens: "./#go?..." without characters that could end the address. */
    static String link(String url) {
        return url != null && url.length() <= 1000 && url.matches("\\./#go\\?[\\w=&%.+-]*") ? url : null;
    }

    /** An arrival is confirmed only at the server that this package was built for. */
    static String ack(String url, String server) {
        if (url == null || server == null || server.isEmpty()) return null;
        try {
            URI u = new URI(url), s = new URI(server);
            boolean same = "https".equals(u.getScheme()) && "https".equals(s.getScheme()) && u.getUserInfo() == null && u.getPort() == -1 && s.getHost() != null && s.getHost().equalsIgnoreCase(u.getHost());
            return same && "/functions/v1/connect-push".equals(u.getPath()) && u.getQuery() != null && u.getQuery().matches("ack=[0-9a-f-]{36}") ? url : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** The server's tag "n" + number of the notification. */
    static String tag(String tag) {
        return tag != null && tag.matches("n[0-9]{1,15}") ? tag : null;
    }

    static String text(String s, int max) {
        String x = s == null ? "" : s.replaceAll("\\p{Cntrl}", " ").trim();
        return x.length() <= max ? x : x.substring(0, max);
    }

    /** A shown notification goes away when its number is no longer among the unread ones. */
    static boolean stale(String tag, Set<Long> unread) {
        return tag(tag) != null && !unread.contains(Long.parseLong(tag.substring(1)));
    }
}
