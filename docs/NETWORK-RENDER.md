# Rendering across computers

Phase **Y13**. The desktop launcher of another computer on your local network renders tiles of your picture, and
yours puts them together. The engine is deterministic (a pixel depends on the scene, the seed and the sample index,
never on the computer, the thread or the order), so the parts match: a picture rendered with helpers is the same
bits as the one this computer renders alone. The code is `engine/crates/rt-app/src/net/`; the page's side is
`src/core/net-render.ts`, `src/io/native-net.ts` and `src/ui/panels/settings-net.ts`.

## What a person does

1. On the **helper**: *Settings ▸ Render engine ▸ Render across computers ▸ Help other computers render*, switched
   on. The row shows the address to type (`192.168.1.20:47870`) and **Show pairing code** shows a code like
   `ABCD-EFGH`, valid for five minutes.
2. On the **computer that renders**: *Render with paired computers ▸ Pair with a helper*: the helper's address and
   the code, **Pair**. The helper is listed (with *Check*, which asks it, and *Forget*).
3. Renders from the queue now ask the helpers: the tiles of each picture are shared, and the row says how many came
   from other computers after each render. *Render with paired computers* off sends nothing anywhere.

Off is the default. Nothing is found by itself: no broadcast, no mDNS; addresses are typed and remembered.

## What is shared, and what is not

* **A still** is cut into the engine's 32-pixel tiles. The tiles wait in one queue; this computer's threads take
  one at a time, and one thread per helper takes a batch (at most eight), sends it and puts what comes back into
  the picture. A helper renders a tile with all the samples (`render_tile`, the engine's own tile loop), so the
  tile is the same bits whoever renders it. The picture then goes through the same end as ever: the denoiser (the
  helper also returns the guide passes it needs), the passes, the 8-bit conversion.
* **An animation** is rendered frame after frame, as the queue always does, and each frame is a whole picture of
  its own RSB (E8's per-frame scene), so each frame is shared tile by tile as a still is. (Whole frames were not
  handed to helpers one by one: see *Limits*.)
* **Failures.** A helper that cannot be reached, answers wrongly, answers with something that is not signed or takes
  more than 15 minutes for a batch is dropped for that render; the tiles it held go back to the queue and this
  computer (or another helper) renders them. The picture is the same; the render only takes longer. The report
  says how many helpers dropped. **Stop** and **Pause** work as ever: they cancel the job, which stops waiting for
  the helpers within a quarter of a second.
* **Not shared, rendered here as before:** a render that finishes by time or by noise (adaptive sampling decides
  with the whole image), a scene with caustics (the photon maps belong to the whole picture), a render with no
  helper paired or with the switch off, and everything of the viewport, Fast and Full. A helper refuses a scene with
  caustics too.

## The design of the security (Y13's security call, recorded in the ROADMAP)

* **Off by default; consent twice.** A computer listens on the network only while *Help other computers render* is
  on (a switch the person flips; it is remembered across launches, and the row says it is on). The computer that
  renders asks only the helpers paired with it, and only while *Render with paired computers* is on.
* **A separate port.** The helper listens on its own port (default 47870, chosen in the row) on every interface of
  the computer. The launcher's own server, which serves the page, stays on `127.0.0.1` only and has no `/net/*`
  route. The helper's port answers `/net/hello`, `/net/pair`, `/net/status`, `/net/scene` and `/net/tiles`, and
  nothing else: no file, no page, no other `/api`.
* **Pairing.** The helper shows a code of 8 characters from a 32-character alphabet (40 bits). The code never
  travels: both computers stretch it (PBKDF2-HMAC-SHA-256, 200 000 rounds) and prove they know it with an HMAC over
  two fresh 128-bit nonces; the helper proves it too, so something else on that address cannot pass for it. The
  key of the pair is an HMAC of the nonces under the stretched code. Five wrong codes close the window; a right one
  closes it too: a code opens one pairing, and expires after five minutes. Keys are in `<data>/net/peers.json`
  (mode `0600` on Unix, the person's own profile on Windows).
* **Every request is signed.** After pairing a request carries the pair's id, a counter, the SHA-256 of its body and
  an HMAC-SHA-256 of method, target, counter and body digest under the pair's key. The helper refuses a missing or
  wrong signature, a pair it does not know, a body that is not the one signed, and a counter that is not greater
  than the last it took from that pair (a copy of a request is refused, and the last counter survives a restart).
  The answer is signed the same way, bound to the request's counter, and the sender refuses an answer that is not.
  The counter is the time in milliseconds (or one more than the last), so it also grows across restarts of the
  sender.
* **Limits before reading.** The signature is checked from the headers before any body is read; a scene is at most
  512 MiB, a request asks for at most 256 tiles and 65 536 samples, at most 16 connections are served at once, each
  serves one request, and slow connections are cut (20 s for a head).
* **No browser.** A request with an `Origin`, `Referer` or `Sec-Fetch-*` header (a browser always adds them) is
  refused on the helper's port before anything else. The page's own `/api/net/*` routes are behind the launcher's
  token and Host/Origin checks like every `/api` route, and never show a key.
* **Only the local network.** The computer that renders connects only to addresses that are loopback, private
  (10/8, 172.16/12, 192.168/16), link-local or unique-local, after resolving the name it was given: a public
  address is refused at pairing and at every request.
* **What a helper can do.** Render the tiles of a scene it was sent (an RSB), and give the pixels back. It cannot
  read the sender's files, run anything, or be told what to open. What it holds is at most two scenes, in memory,
  until another comes; nothing is written to its disk but the pair's key.
* **What a computer that renders can ask.** Nothing but those few routes of the helpers it is paired with.

### Threat model

| Who | Can | Cannot |
| --- | --- | --- |
| A program or person on the network that is not paired | Learn that a Repackshot helper is on that port (`/net/hello`, no name, no state); try codes while a window is open (five tries) | Send work, read anything, learn a name, replay a request, pair without the code |
| A web page in the person's browser | Nothing: `Origin`, `Referer` and `Sec-Fetch-*` are refused, and the page has no key | Send or read anything on either port |
| Someone who sees the network traffic (not paired) | Read the project and the pixels (nothing is encrypted); with a captured pairing, guess the code offline (40 bits, 200 000 rounds each) | Alter or replay a request or an answer once paired; find the key without the code |
| Someone who can change the traffic (a man in the middle) | Cut it or slow it (the render then finishes here); read it | Make a helper render something else, or hand back pixels the sender accepts, without the key |
| A malicious paired computer | Make a helper spend its CPU on its scenes, and send it a scene that crashes the parser (the helper is a process of its own and answers an error) | Read the helper's files; reach the helper's other paired computers |
| A malicious helper | Hand back wrong pixels (the signature proves who sent them, not that they are right) | Read the sender's files |

### The limits, said plainly

* **There is no encryption.** `std` has no TLS and the engine takes no dependencies. The project and the pixels
  travel in clear text on your network, signed so that nothing can be changed or replayed. The page says so beside
  the switches ("The project travels unencrypted on your network"). Use it on a network you trust.
* **A code is 40 bits.** Against someone who recorded the pairing, the 200 000 rounds make a guess cost real
  time, not a stop. Pair on a network you trust, with nobody else listening; forget a pair you doubt, which closes
  it at once on the helper.
* **A helper you pair is trusted with your scene.** It sees the project. A wrong pixel from a helper is not
  detected (the image is not checked against a second render).
* **The signature is of the pair, not of the person.** Anyone with the file `<data>/net/peers.json` is that
  computer for the pairs in it.

## The wire

Plain HTTP/1.1, one request per connection, `Connection: close`.

Unsigned:

* `GET /net/hello` → `{"app":"repackshot","net":1}`.
* `POST /net/pair`, JSON `{"v":1,"name","nonce","proof"}` → `{"id","name","nonce","confirm"}` (403 `no-code`,
  `wrong-code`, `code-closed`).

Signed (headers `X-RS-Peer`, `X-RS-Counter`, `X-RS-Digest`, `X-RS-Mac`):

* `GET /net/status` → `{"net":1,"threads","version"}`.
* `PUT /net/scene?scene=<sha256 of the body>`, the RSB → `{"stored":true}` (422 `unsupported` for caustics).
* `POST /net/tiles?scene=&mask=<pass bits>&samples=<n>&tiles=<i,j,k>` → `RNT1`, the tiles asked for, each with its
  film (`rgb`, `weight`, `alpha`, `lum2`) and, with a pass mask, every plane of its pass film (404 `no-scene` when
  the helper holds no such scene: the sender sends it and asks again).

`X-RS-Mac` of a request is HMAC-SHA-256 under the pair's key of `RS-NET1 request\n<method>\n<target>\n<counter>\n<digest>`;
of an answer, `RS-NET1 response\n<counter>\n<status>\n<digest>`.

The page's routes (`/api/net/*`, behind the launcher's token): `GET status`, `POST helper`, `POST code`,
`POST use`, `POST pair`, `DELETE helpers/<id>`, `DELETE clients/<id>`, `POST helpers/<id>/check`. `/api/info` says
`netApi: 1` (desktop only), and `POST /api/render?kind=final&network=1` asks for a shared render (the queue's
renders do; the launcher decides whether it can).

## Limits of the feature

* **Frames are shared tile by tile, one frame at a time.** Handing whole frames to different helpers at once would
  need the queue to run several frames together; it does not, and the result is the same.
* **While a shared render runs, its progress is the share of tiles in**, not samples (the picture arrives at the
  end, and the live view shows nothing until then).
* **The helper's threads are all of its threads**, at normal priority; it does not look at what its person is doing.
* **The helper renders one batch at a time** and the sender one request per helper at a time.
* **No discovery.** An address is typed, once.
* **Windows firewall.** The first time a helper listens, Windows may ask whether to let Repackshot through the
  firewall: that is the question it is, answer it for private networks only.

## Tests

`engine/crates/rt-app/tests/net.rs`: the closed port (off, on, off again), the loopback server never serves
`/net/*`, pairing (right and wrong code, five wrong codes, a used code, a public address, a fake that does not know
the code), the helper's refusals (unsigned, wrong key, unknown pair, altered target, replayed and older counters, a
browser header, a body that is not the signed one, a forgotten pair), the sender's refusal of an unsigned answer, a
still and an animation shared between two launchers on loopback and equal bit for bit to the single-launcher
render (with and without the denoiser), a helper that is gone, a scene that is not shared, and tile A from one
launcher plus tile B from another equal to the whole picture. Unit tests: HMAC against RFC 4231, PBKDF2 against its
published vectors, the codes, the signatures, the tile wire, the queue. `tests/y13-network-render.test.ts`: the
page's side. `docs/testing/windows-checklist.md` has a point to try it on two real computers.
