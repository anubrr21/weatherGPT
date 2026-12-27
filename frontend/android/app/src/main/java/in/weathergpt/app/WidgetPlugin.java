package in.weathergpt.app;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WeatherWidget")
public class WidgetPlugin extends Plugin {

    @PluginMethod
    public void update(PluginCall call) {
        Double lat = call.getDouble("lat");
        Double lon = call.getDouble("lon");
        String api = call.getString("api");
        if (lat == null || lon == null || api == null) {
            call.reject("lat, lon and api are needed");
            return;
        }
        JSObject labels = call.getObject("labels", new JSObject());
        WidgetStore.setPlace(getContext(), call.getString("place", "WeatherGPT"), lat, lon, api, call.getString("lang", "en"), labels.toString());
        WeatherWidget.renderAll(getContext());
        WidgetJob.refreshSoon(getContext());
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context context = getContext();
        JSObject result = new JSObject();
        result.put("placed", WeatherWidget.ids(context).length);
        result.put("canAdd", Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && AppWidgetManager.getInstance(context).isRequestPinAppWidgetSupported());
        call.resolve(result);
    }

    @PluginMethod
    public void add(PluginCall call) {
        boolean asked = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            asked = AppWidgetManager.getInstance(getContext()).requestPinAppWidget(new ComponentName(getContext(), WeatherWidget.class), null, null);
        }
        JSObject result = new JSObject();
        result.put("asked", asked);
        call.resolve(result);
    }
}
