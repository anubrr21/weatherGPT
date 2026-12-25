from app.main import app


def test_every_route_loads():
    paths = set(app.openapi()["paths"])
    assert {"/api/weather", "/api/cyclones/live", "/api/lightning/live", "/api/push/subscribe", "/api/logistics/shipment", "/api/work/farm", "/api/maps/fields", "/api/verify"} <= paths


def test_bundled_data_is_present():
    from app.services import cyclones, logistics, trips

    assert len(cyclones.history()["storms"]) > 300
    assert (cyclones.HISTORY.parent / "shelters.json").exists()
    assert (trips.RAIL / "india_rail.npz").exists() and (trips.RAIL / "stations.json").exists()
    assert logistics.LANE_CACHE.exists()
