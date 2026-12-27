package in.weathergpt.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.icu.text.SimpleDateFormat;
import android.icu.util.TimeZone;
import android.os.Build;
import android.os.Bundle;
import android.text.format.DateFormat;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import java.text.ParseException;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

public class WeatherWidget extends AppWidgetProvider {

    static final String REFRESH = "in.weathergpt.app.WIDGET_REFRESH";
    private static final long HOUR = 60 * 60 * 1000L;
    private static final int HOURS_SHOWN = 6;

    static int[] ids(Context context) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, WeatherWidget.class));
    }

    static void renderAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int id : ids(context)) render(context, manager, id);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) render(context, manager, id);
        WidgetJob.refreshSoon(context);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        render(context, manager, id);
    }

    @Override
    public void onDisabled(Context context) {
        WidgetJob.cancel(context);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (REFRESH.equals(intent.getAction())) {
            for (int id : ids(context)) {
                RemoteViews views = views(context, id, AppWidgetManager.getInstance(context));
                AppWidgetManager.getInstance(context).updateAppWidget(id, views);
            }
            WidgetJob.refreshSoon(context);
        }
    }

    private static void render(Context context, AppWidgetManager manager, int id) {
        manager.updateAppWidget(id, views(context, id, manager));
    }

    private static RemoteViews views(Context context, int id, AppWidgetManager manager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Map<SizeF, RemoteViews> sizes = new HashMap<>();
            sizes.put(new SizeF(110, 50), build(context, R.layout.widget_strip, 0, false));
            sizes.put(new SizeF(110, 118), build(context, R.layout.widget_small, 0, false));
            sizes.put(new SizeF(110, 172), build(context, R.layout.widget_small, 0, true));
            sizes.put(new SizeF(230, 118), build(context, R.layout.widget_wide, 0, false));
            sizes.put(new SizeF(230, 138), build(context, R.layout.widget_wide, 0, true));
            sizes.put(new SizeF(230, 175), build(context, R.layout.widget_wide, 5, false));
            sizes.put(new SizeF(230, 205), build(context, R.layout.widget_wide, 5, true));
            sizes.put(new SizeF(330, 205), build(context, R.layout.widget_wide, HOURS_SHOWN, true));
            return new RemoteViews(sizes);
        }
        Bundle options = manager.getAppWidgetOptions(id);
        int width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250);
        int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 118);
        if (height < 118) return build(context, R.layout.widget_strip, 0, false);
        if (width < 230) return build(context, R.layout.widget_small, 0, height >= 172);
        return build(context, R.layout.widget_wide, height < 175 ? 0 : width < 330 ? 5 : HOURS_SHOWN, height < 175 ? height >= 138 : height >= 205);
    }

    static RemoteViews build(Context context, int layout, int hoursShown, boolean roomForWarning) {
        RemoteViews views = new RemoteViews(context.getPackageName(), layout);
        JSONObject weather = WidgetStore.json(context, "weather");
        JSONObject labels = WidgetStore.json(context, "labels");
        String lang = WidgetStore.open(context).getString("lang", "en");
        boolean wide = layout == R.layout.widget_wide;
        boolean strip = layout == R.layout.widget_strip;
        long now = System.currentTimeMillis();
        long offset = weather.optLong("utc_offset_seconds", 19800) * 1000L;

        views.setInt(R.id.widget_root, "setLayoutDirection", "ur".equals(lang) ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
        views.setTextViewText(R.id.widget_place, WidgetStore.open(context).getString("place", "WeatherGPT"));
        Intent open = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        views.setOnClickPendingIntent(R.id.widget_root, PendingIntent.getActivity(context, 7101, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        if (!strip) {
            Intent again = new Intent(context, WeatherWidget.class).setAction(REFRESH);
            views.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(context, 7102, again, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }

        JSONArray hours = weather.optJSONArray("hourly");
        JSONObject current = weather.optJSONObject("current");
        int first = 0;
        while (hours != null && first < hours.length() && time(hours.optJSONObject(first), offset) + HOUR <= now) first++;
        long fetched = WidgetStore.open(context).getLong("fetched", 0);
        if (current != null && now - fetched > 75 * 60 * 1000L) current = hours != null && first < hours.length() ? hours.optJSONObject(first) : null;

        if (current == null) {
            views.setInt(R.id.widget_root, "setBackgroundResource", R.drawable.widget_bg_night);
            views.setImageViewResource(R.id.widget_icon, R.drawable.widget_partly_day);
            views.setTextViewText(R.id.widget_temp, "--°");
            boolean chosen = !WidgetStore.open(context).getString("at", "").isEmpty();
            views.setTextViewText(R.id.widget_condition, chosen ? labels.optString("waiting", "Waiting for the internet") : labels.optString("setup", "Tap to choose your place"));
            views.setTextViewText(R.id.widget_range, "");
            if (!strip) views.setViewVisibility(R.id.widget_warning, View.GONE);
            if (wide) {
                views.setViewVisibility(R.id.widget_hours, View.GONE);
                views.setViewVisibility(R.id.widget_updated, View.GONE);
            }
            return views;
        }

        int code = current.optInt("weather_code", 3);
        boolean day = current.optInt("is_day", 1) == 1;
        String kind = kind(code);
        views.setInt(R.id.widget_root, "setBackgroundResource", background(kind, day));
        views.setImageViewResource(R.id.widget_icon, icon(kind, day));
        views.setTextViewText(R.id.widget_temp, degrees(current.optDouble("temperature_2m")));
        String condition = labels.optString(kind, fallback(kind));
        views.setTextViewText(R.id.widget_condition, condition);
        views.setContentDescription(R.id.widget_icon, condition);

        JSONObject today = today(weather, now + offset);
        StringBuilder range = new StringBuilder();
        if (today != null) range.append("↑").append(degrees(today.optDouble("temperature_2m_max"))).append("  ↓").append(degrees(today.optDouble("temperature_2m_min")));
        if (wide && !Double.isNaN(current.optDouble("apparent_temperature"))) {
            if (range.length() > 0) range.append("  ·  ");
            range.append(labels.optString("feels", "Feels like")).append(" ").append(degrees(current.optDouble("apparent_temperature")));
        }
        views.setTextViewText(R.id.widget_range, range);

        JSONObject warning = WidgetStore.json(context, "warning");
        boolean active = warning.optInt("count") > 0 && warning.optLong("until") > now;
        String alert = "⚠ " + labels.optString("warning", "Official warning");
        if (active && !roomForWarning) views.setTextViewText(strip ? R.id.widget_condition : R.id.widget_range, alert);
        views.setTextColor(strip ? R.id.widget_condition : R.id.widget_range, active && !roomForWarning ? 0xFFFFC27A : strip ? 0xE0FFFFFF : 0xD8FFFFFF);
        if (!strip) {
            views.setViewVisibility(R.id.widget_warning, active && roomForWarning ? View.VISIBLE : View.GONE);
            String event = "en".equals(lang) ? warning.optString("event") : "";
            views.setTextViewText(R.id.widget_warning, alert + (event.isEmpty() ? "" : ": " + event));
        }

        if (wide) {
            views.removeAllViews(R.id.widget_hours);
            int from = first + 1;
            for (int i = from; hours != null && i < hours.length() && i < from + hoursShown; i++) views.addView(R.id.widget_hours, hour(context, hours.optJSONObject(i), offset, lang));
            views.setViewVisibility(R.id.widget_hours, hoursShown > 0 ? View.VISIBLE : View.GONE);
            views.setViewVisibility(R.id.widget_updated, hoursShown > 0 && roomForWarning && !active ? View.VISIBLE : View.GONE);
            views.setTextViewText(R.id.widget_updated, labels.optString("updated", "Updated") + " " + clock(context, fetched, java.util.TimeZone.getDefault().getOffset(fetched), lang, true));
        }
        return views;
    }

    private static RemoteViews hour(Context context, JSONObject item, long offset, String lang) {
        RemoteViews cell = new RemoteViews(context.getPackageName(), R.layout.widget_hour);
        cell.setTextViewText(R.id.hour_time, clock(context, time(item, offset), offset, lang, false));
        cell.setImageViewResource(R.id.hour_icon, icon(kind(item.optInt("weather_code", 3)), item.optInt("is_day", 1) == 1));
        cell.setTextViewText(R.id.hour_temp, degrees(item.optDouble("temperature_2m")));
        int rain = item.optInt("precipitation_probability");
        cell.setTextViewText(R.id.hour_rain, rain >= 10 ? rain + "%" : " ");
        return cell;
    }

    static String clock(Context context, long at, long offset, String lang, boolean minutes) {
        String pattern = DateFormat.is24HourFormat(context) ? "HH:mm" : minutes ? "h:mm a" : "h a";
        SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.forLanguageTag(lang + "-IN-u-nu-latn"));
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(at + offset));
    }

    private static SimpleDateFormat utc(String pattern) {
        SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format;
    }

    static long time(JSONObject item, long offset) {
        if (item == null) return 0;
        try {
            return utc("yyyy-MM-dd'T'HH:mm").parse(item.optString("time")).getTime() - offset;
        } catch (ParseException e) {
            return 0;
        }
    }

    private static JSONObject today(JSONObject weather, long local) {
        JSONArray days = weather.optJSONArray("daily");
        String date = utc("yyyy-MM-dd").format(new Date(local));
        for (int i = 0; days != null && i < days.length(); i++) if (date.equals(days.optJSONObject(i).optString("time"))) return days.optJSONObject(i);
        return null;
    }

    private static String degrees(double value) {
        return Double.isNaN(value) ? "--°" : Math.round(value) + "°";
    }

    static String kind(int code) {
        if (code == 0) return "clear";
        if (code <= 2) return "partly";
        if (code == 45 || code == 48) return "fog";
        if (code >= 95) return "storm";
        if ((code >= 71 && code <= 77) || code == 85 || code == 86) return "snow";
        if (code >= 51 && code <= 57) return "drizzle";
        if (code >= 61) return "rain";
        return "cloud";
    }

    private static String fallback(String kind) {
        switch (kind) {
            case "clear": return "Clear sky";
            case "partly": return "Partly cloudy";
            case "fog": return "Fog";
            case "storm": return "Thunderstorm";
            case "snow": return "Snow";
            case "drizzle": return "Drizzle";
            case "rain": return "Rain";
            default: return "Cloudy";
        }
    }

    private static int background(String kind, boolean day) {
        switch (kind) {
            case "storm": return R.drawable.widget_bg_storm;
            case "rain": case "drizzle": return R.drawable.widget_bg_rain;
            case "clear": case "partly": return day ? R.drawable.widget_bg_day : R.drawable.widget_bg_night;
            default: return day ? R.drawable.widget_bg_cloud : R.drawable.widget_bg_night;
        }
    }

    private static int icon(String kind, boolean day) {
        switch (kind) {
            case "clear": return day ? R.drawable.widget_clear_day : R.drawable.widget_clear_night;
            case "partly": return day ? R.drawable.widget_partly_day : R.drawable.widget_partly_night;
            case "fog": return R.drawable.widget_fog;
            case "storm": return R.drawable.widget_storm;
            case "snow": return R.drawable.widget_snow;
            case "drizzle": return R.drawable.widget_drizzle;
            case "rain": return R.drawable.widget_rain;
            default: return R.drawable.widget_cloud;
        }
    }
}
