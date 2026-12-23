package demo.building360.intelligence;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Extras.register(this); // before the web view starts
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
