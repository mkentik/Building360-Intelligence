package demo.building360.intelligence;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Set;
import org.junit.Test;

public class PushRulesTest {
    private static final String SERVER = "https://x.example.invalid", ID = "00000000-0000-4000-8000-000000000001";

    @Test
    public void opensOnlyScreensOfTheApp() {
        String ok = "./#go?kind=message&org=" + ID + "&building=b1&n=7";
        assertEquals(ok, PushRules.link(ok));
        for (String x : new String[] { null, "", "https://evil.example.invalid/#go?", "javascript:alert(1)", "./#go?a=<script>", "./../x", ok + "\n" }) assertNull(x, PushRules.link(x));
    }

    @Test
    public void confirmsOnlyAtItsOwnServer() {
        String ok = SERVER + "/functions/v1/connect-push?ack=" + ID;
        assertEquals(ok, PushRules.ack(ok, SERVER));
        assertNull(PushRules.ack(ok, ""));
        for (String x : new String[] { null, ok.replace("https", "http"), ok.replace("x.example", "evil.example"), ok.replace("https://", "https://x.example.invalid@evil."), ok.replace("connect-push", "onboard"), ok + "&x=1", ok.replace(".invalid/", ".invalid:8443/") }) assertNull(x, PushRules.ack(x, SERVER));
    }

    @Test
    public void removesOnlyReadNotifications() {
        assertTrue(PushRules.stale("n7", Set.of(8L)));
        assertFalse(PushRules.stale("n7", Set.of(7L)));
        assertFalse(PushRules.stale("other", Set.of()));
        assertEquals("a b", PushRules.text(" a\nb ", 10));
        assertNull(PushRules.tag("n7; x"));
    }
}
