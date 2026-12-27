package in.weathergpt.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;

final class WidgetStore {

    private static final String FILE = "weathergpt_widget";

    private WidgetStore() {}

    static SharedPreferences open(Context context) {
        return context.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static void setPlace(Context context, String place, double lat, double lon, String api, String lang, String labels) {
        SharedPreferences store = open(context);
        String at = lat + "," + lon;
        SharedPreferences.Editor edit = store.edit();
        if (!at.equals(store.getString("at", ""))) edit.remove("weather").remove("warning").remove("fetched");
        edit.putString("at", at).putString("place", place).putString("api", api).putString("lang", lang).putString("labels", labels).apply();
    }

    static void setWeather(Context context, String at, JSONObject weather, String warning) {
        SharedPreferences store = open(context);
        if (!at.equals(store.getString("at", ""))) return;
        SharedPreferences.Editor edit = store.edit();
        if (weather != null) edit.putString("weather", weather.toString()).putLong("fetched", System.currentTimeMillis());
        if (warning != null) edit.putString("warning", warning);
        edit.apply();
    }

    static JSONObject json(Context context, String key) {
        try {
            return new JSONObject(open(context).getString(key, "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }
}
