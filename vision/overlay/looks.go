package overlay

import (
	"fmt"

	"github.com/godbus/dbus/v5"
)

// looks asks the desktop whether it is dark and wants less motion, and hears
// when that changes. A desktop without a settings portal keeps the defaults.
func looks(in chan<- asked) {
	bus, err := dbus.SessionBusPrivateNoAutoStartup()
	if err != nil {
		return
	}
	defer bus.Close()
	if bus.Auth(nil) != nil || bus.Hello() != nil {
		return
	}
	tell := func(key string, v dbus.Variant) {
		for inner, ok := v.Value().(dbus.Variant); ok; inner, ok = v.Value().(dbus.Variant) {
			v = inner
		}
		line := ""
		switch now := v.Value().(type) {
		case uint32:
			if key == "color-scheme" {
				line = fmt.Sprintf(`{"op":"style","dark":%t}`, now == 1)
			}
		case bool:
			if key == "enable-animations" {
				line = fmt.Sprintf(`{"op":"style","still":%t}`, !now)
			}
		}
		if line != "" {
			in <- asked{[]byte(line), func(any) {}, false}
		}
	}
	const portal = "org.freedesktop.portal.Settings"
	changes := make(chan *dbus.Signal, 16)
	bus.Signal(changes)
	_ = bus.AddMatchSignal(dbus.WithMatchInterface(portal), dbus.WithMatchMember("SettingChanged"))
	settings := bus.Object("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop")
	for _, ask := range [][2]string{{"org.freedesktop.appearance", "color-scheme"}, {"org.gnome.desktop.interface", "enable-animations"}} {
		var v dbus.Variant
		if settings.Call(portal+".Read", 0, ask[0], ask[1]).Store(&v) == nil {
			tell(ask[1], v)
		}
	}
	for change := range changes {
		if len(change.Body) != 3 {
			continue
		}
		key, _ := change.Body[1].(string)
		if v, ok := change.Body[2].(dbus.Variant); ok {
			tell(key, v)
		}
	}
}
