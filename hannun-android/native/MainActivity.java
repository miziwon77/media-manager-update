package com.teamhannun.hannun;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(HannunMediaPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
