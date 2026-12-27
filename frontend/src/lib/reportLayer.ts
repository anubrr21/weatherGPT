import L from 'leaflet'
import '../components/reports/reports.css'
import { grouped, kindOf, openReport, pinHtml, type SkyReport } from './reports'

export function reportLayer(map: L.Map) {
  const layer = L.layerGroup().addTo(map)
  let all: SkyReport[] = []
  const draw = () => {
    layer.clearLayers()
    for (const group of grouped(all, 360 / 2 ** map.getZoom() / 7)) {
      L.marker([group.lat, group.lon], { icon: L.divIcon({ className: 'sky-pin-holder', html: pinHtml(group), iconSize: [34, 34], iconAnchor: [17, 17] }), title: kindOf(group.top.kind).says, keyboard: true })
        .on('click', () => (group.count > 1 && map.getZoom() < map.getMaxZoom() ? map.flyTo([group.lat, group.lon], Math.min(map.getMaxZoom(), map.getZoom() + 2), { duration: 0.7 }) : openReport(group.top.id)))
        .addTo(layer)
    }
  }
  map.on('zoomend', draw)
  return (reports: SkyReport[]) => {
    all = reports
    draw()
  }
}
