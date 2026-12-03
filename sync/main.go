// burrow-sync version 1: moves every lane from the device to the cloud, critical first.
//
// Settings (environment variables, all optional):
//
//	BURROW_SOURCE_URL  the NATS server that holds the lanes (default nats://localhost:4223, the device leaf)
//	BURROW_TARGET_URL  where to send; empty means through the source server, the normal device setup
//	BURROW_LANES       the streams to drain, most important first (default CRITICAL,BULK)
//	BURROW_CONSUMER    our bookmark in each stream. Default: found in each lane (see findConsumer)
//	BURROW_GATEWAY     a name for this relay; when set, each message gets a Burrow-Gateway header
//
// Relay mode: a site hub (for example a home hub with many leafs) drains its own INGEST stream
// to the cloud hub. Messages already named ingest.<site>... keep their subject and their ID.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

const (
	batchSize = 10                     // messages per batch
	minWait   = 1 * time.Second        // first wait after a failure
	maxWait   = 30 * time.Second       // longest wait after many failures
	idleWait  = 500 * time.Millisecond // pause when every lane is empty
	checkWait = 10 * time.Second       // how often to check, while idle, that our bookmarks still exist
)

type inFlight struct {
	msg    jetstream.Msg
	future jetstream.PubAckFuture
}

// The lanes, most important first. A lane is sent only when every lane above it is empty.
var lanes = strings.Split(env("BURROW_LANES", "CRITICAL,BULK"), ",")

var (
	sourceURL = env("BURROW_SOURCE_URL", "nats://localhost:4223")
	targetURL = env("BURROW_TARGET_URL", "")
	consumer  = env("BURROW_CONSUMER", "")
	gateway   = env("BURROW_GATEWAY", "")
)

// reportConn carries batch reports for the lab dashboard. It is always the source server.
var reportConn *nats.Conn

// env reads 1 setting, with a default when it is not set.
func env(name, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v
	}
	return fallback
}

func main() {
	// 1. Connect to the source. On a device that is the leaf, and the device never talks to the hub directly.
	nc, err := nats.Connect(sourceURL, nats.MaxReconnects(-1))
	if err != nil {
		log.Fatalf("connect: %v", err)
	}
	defer nc.Close()
	reportConn = nc

	src, err := jetstream.New(nc)
	if err != nil {
		log.Fatalf("jetstream: %v", err)
	}

	// Where messages go. By default through the same server; in relay mode a second connection.
	js := src
	if targetURL != "" {
		tc, err := nats.Connect(targetURL, nats.MaxReconnects(-1))
		if err != nil {
			log.Fatalf("connect target: %v", err)
		}
		defer tc.Close()
		js, err = jetstream.New(tc)
		if err != nil {
			log.Fatalf("jetstream target: %v", err)
		}
	}

	ctx := context.Background()

	// Find our bookmark in each lane, in the same order as lanes.
	var consumers []jetstream.Consumer
	for _, lane := range lanes {
		cons, err := findConsumer(ctx, src, lane)
		if err != nil {
			log.Fatalf("find consumer in %s: %v", lane, err)
		}
		consumers = append(consumers, cons)
	}
	mode := "device"
	if targetURL != "" {
		mode = "relay"
	}
	log.Printf("burrow-sync v1 started (%s): %v -> hub, batches of %d", mode, lanes, batchSize)

	// How long to wait after a failed batch. It doubles after each failure and resets after a success.
	wait := minWait
	lastCheck := time.Now()

	// 2. Loop forever: send 1 batch from the most important lane that has work, then start again from the top.
	for {
		sent := 0
		failed := false
		for i, cons := range consumers {
			sent, failed = sendBatch(ctx, js, cons, lanes[i])
			if sent > 0 || failed {
				break
			}
		}

		// A bookmark can be replaced while we run (migrateLanes() renames "sync" to "sync-<site>").
		// Then fetches fail or come back empty, so check after a failure, and now and then while idle.
		if failed || time.Since(lastCheck) > checkWait {
			refind(ctx, src, consumers)
			lastCheck = time.Now()
		}

		if failed {
			time.Sleep(wait)
			wait = min(wait*2, maxWait)
		} else {
			wait = minWait
		}
		if sent == 0 && !failed {
			time.Sleep(idleWait)
		}
	}
}

// sendBatch takes up to batchSize messages from 1 lane and sends them to the hub.
// It returns how many the hub confirmed, and true if something failed.
func sendBatch(ctx context.Context, js jetstream.JetStream, cons jetstream.Consumer, lane string) (int, bool) {
	start := time.Now()

	// NoWait: take what is there now. An empty lane returns at once, so the next lane gets its turn.
	batch, err := cons.FetchNoWait(batchSize)
	if err != nil {
		log.Printf("%s: fetch failed, will retry: %v", lane, err)
		return 0, true
	}

	var flights []inFlight

	failed := false

	for msg := range batch.Messages() {
		if failed {
			_ = msg.Nak()
			continue
		}

		future, err := forward(js, msg, lane)

		if err != nil {
			log.Printf("%s: send failed, will retry: %v", lane, err)
			_ = msg.Nak()
			failed = true
			continue
		}

		flights = append(flights, inFlight{msg, future})
	}

	if err := batch.Error(); err != nil && !errors.Is(err, jetstream.ErrNoMessages) {
		log.Printf("%s: fetch ended with an error, will retry: %v", lane, err)
		failed = true
	}

	sent := 0
	for _, f := range flights {
		if failed {
			_ = f.msg.Nak()
			continue
		}
		select {
		case <-f.future.Ok():
			if err := f.msg.Ack(); err != nil {
				log.Printf("%s: ack: %v", lane, err)
			}
			sent++
		case err := <-f.future.Err():
			log.Printf("%s: hub did not confirm, will retry: %v", lane, err)
			_ = f.msg.Nak()
			failed = true
		case <-time.After(10 * time.Second):
			log.Printf("%s: no confirm in 10 s, will retry", lane)
			_ = f.msg.Nak()
			failed = true
		}
	}

	if sent > 0 {
		log.Printf("%s: sent %d", lane, sent)
	}
	if sent > 0 || failed {
		report(js, batchReport{Lane: lane, Sent: sent, Failed: failed, Start: start.UnixMilli(), Ms: time.Since(start).Milliseconds()})
	}
	return sent, failed
}

// findConsumer finds our bookmark in 1 lane. BURROW_CONSUMER names it, if set. Otherwise it is
// the lane's "sync-<site>" consumer (SDK 0.5.0 and newer), or "sync" on lanes made before that.
func findConsumer(ctx context.Context, src jetstream.JetStream, lane string) (jetstream.Consumer, error) {
	if consumer != "" {
		return src.Consumer(ctx, lane, consumer)
	}
	stream, err := src.Stream(ctx, lane)
	if err != nil {
		return nil, err
	}
	var names []string
	lister := stream.ConsumerNames(ctx)
	for name := range lister.Name() {
		names = append(names, name)
	}
	if err := lister.Err(); err != nil {
		return nil, err
	}
	name := pickConsumer(names)
	if name == "" {
		return nil, fmt.Errorf("no sync consumer (found %v)", names)
	}
	return stream.Consumer(ctx, name)
}

// pickConsumer chooses our bookmark from a lane's consumer names: a "sync-<site>" name first, then
// the old shared "sync". A lane holds 1 site, so there is at most 1 "sync-" name; if there are
// more, the first in order wins, so the choice is the same every time.
func pickConsumer(names []string) string {
	var site []string
	legacy := false
	for _, n := range names {
		if strings.HasPrefix(n, "sync-") {
			site = append(site, n)
		}
		if n == "sync" {
			legacy = true
		}
	}
	if len(site) > 0 {
		sort.Strings(site)
		return site[0]
	}
	if legacy {
		return "sync"
	}
	return ""
}

// refind looks up any bookmark that no longer exists and replaces it in consumers.
func refind(ctx context.Context, src jetstream.JetStream, consumers []jetstream.Consumer) {
	for i, cons := range consumers {
		_, err := cons.Info(ctx)
		if !errors.Is(err, jetstream.ErrConsumerNotFound) {
			continue
		}
		found, err := findConsumer(ctx, src, lanes[i])
		if err != nil {
			log.Printf("%s: our consumer is gone and no new one was found, will retry: %v", lanes[i], err)
			continue
		}
		consumers[i] = found
		log.Printf("%s: now using consumer %s", lanes[i], found.CachedInfo().Name)
	}
}

// batchReport describes 1 batch, for the lab dashboard's batch timeline.
type batchReport struct {
	Lane   string `json:"lane"`
	Sent   int    `json:"sent"`
	Failed bool   `json:"failed"`
	Start  int64  `json:"start"` // when the batch began, in Unix milliseconds
	Ms     int64  `json:"ms"`    // how long the batch took, in milliseconds
}

// report sends 1 batch report as a plain NATS message on the device. Nothing stores it:
// if the dashboard is not listening, the message is dropped, and burrow-sync does not wait.
func report(js jetstream.JetStream, r batchReport) {
	body, err := json.Marshal(r)
	if err != nil {
		return
	}
	_ = reportConn.Publish("burrow.sync.batch", body)
}

// forward publishes 1 device message to the hub's INGEST stream and sends and does not wait
func forward(js jetstream.JetStream, msg jetstream.Msg, lane string) (jetstream.PubAckFuture, error) {
	meta, err := msg.Metadata()
	if err != nil {
		return nil, err
	}

	subject := hubSubject(msg.Subject())
	id := messageID(msg.Headers().Get(jetstream.MsgIDHeader), subject, lane, meta.Sequence.Stream)

	out := &nats.Msg{Subject: subject, Data: msg.Data(), Header: nats.Header{}}
	for key, values := range msg.Headers() {
		if strings.HasPrefix(key, "Nats-") {
			continue
		}
		out.Header[key] = values
	}
	// The device's original time. A relay keeps the time the first hop already set.
	if out.Header.Get("Burrow-Sent-At") == "" {
		out.Header.Set("Burrow-Sent-At", meta.Timestamp.UTC().Format(time.RFC3339Nano))
	}
	if gateway != "" {
		out.Header.Set("Burrow-Gateway", gateway)
	}

	return js.PublishMsgAsync(out, jetstream.WithMsgID(id))
}

// hubSubject names a message on the hub.
// site.device01.bulk.logs.app -> ingest.device01.bulk.logs.app. A relay's messages already start
// with ingest., so they keep their subject.
func hubSubject(subject string) string {
	if strings.HasPrefix(subject, "ingest.") {
		return subject
	}
	return "ingest." + strings.TrimPrefix(subject, "site.")
}

// messageID is the ID the hub uses to drop doubles. The same message always gets the same ID,
// so if we send it twice the hub keeps 1 copy. A message without an ID gets one from its site,
// lane and place in the lane. The site is part of it, because 2 sites can share 1 hub.
func messageID(existing, hubSubject, lane string, seq uint64) string {
	if existing != "" {
		return existing
	}
	site := "unknown"
	if parts := strings.Split(hubSubject, "."); len(parts) > 1 && parts[1] != "" {
		site = parts[1]
	}
	return fmt.Sprintf("%s-%s-%d", site, lane, seq)
}
