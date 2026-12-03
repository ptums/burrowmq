package main

import "testing"

func TestHubSubject(t *testing.T) {
	cases := map[string]string{
		"site.tm3.critical.thn.event.ping":   "ingest.tm3.critical.thn.event.ping",
		"ingest.tm3.critical.thn.event.ping": "ingest.tm3.critical.thn.event.ping",
	}
	for in, want := range cases {
		if got := hubSubject(in); got != want {
			t.Errorf("hubSubject(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestMessageIDKeepsExisting(t *testing.T) {
	if got := messageID("abc", "ingest.tm3.critical.x", "CRITICAL", 7); got != "abc" {
		t.Errorf("got %q, want abc", got)
	}
}

func TestMessageIDDiffersPerSite(t *testing.T) {
	a := messageID("", "ingest.tm2.critical.x", "CRITICAL", 123)
	b := messageID("", "ingest.tm3.critical.x", "CRITICAL", 123)
	if a == b {
		t.Errorf("2 sites made the same ID %q", a)
	}
	if a != "tm2-CRITICAL-123" {
		t.Errorf("got %q, want tm2-CRITICAL-123", a)
	}
}

func TestPickConsumer(t *testing.T) {
	cases := []struct {
		names []string
		want  string
	}{
		{[]string{"sync"}, "sync"},
		{[]string{"sync-tm3"}, "sync-tm3"},
		{[]string{"sync", "sync-tm3"}, "sync-tm3"},
		{[]string{"other", "sync-b", "sync-a"}, "sync-a"},
		{[]string{"uplink"}, ""},
		{nil, ""},
	}
	for _, c := range cases {
		if got := pickConsumer(c.names); got != c.want {
			t.Errorf("pickConsumer(%v) = %q, want %q", c.names, got, c.want)
		}
	}
}
