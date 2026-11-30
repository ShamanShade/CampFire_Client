package io.github.shamanshade.campfire;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CallPlugin.class);       // window.Capacitor.Plugins.Call (start/stop the call service)
        super.onCreate(savedInstanceState);
    }
}
