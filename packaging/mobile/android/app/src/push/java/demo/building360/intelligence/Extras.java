package demo.building360.intelligence;

import com.getcapacitor.BridgeActivity;

/** Parts that only the staging and production packages have. */
final class Extras {
    private Extras() {}

    static void register(BridgeActivity activity) {
        activity.registerPlugin(PushPlugin.class);
    }
}
