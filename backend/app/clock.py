from datetime import date, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))


def now() -> datetime:
    return datetime.now(IST).replace(tzinfo=None)


def day_name(value: str | date) -> str:
    day = date.fromisoformat(value[:10]) if isinstance(value, str) else value
    return f"{day:%A} {day.day} {day:%B}"


def calendar(days: int = 16) -> str:
    today = now().date()
    labels = {0: "today", 1: "tomorrow"}
    return "; ".join(
        f"{today + timedelta(days=n)} = {day_name(today + timedelta(days=n))}" + (f" ({labels[n]})" if n in labels else "") for n in range(days)
    )
