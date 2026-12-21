# Sledline

Draw the run, then watch a pack of riders race down it. A 3D sledding toy inspired by Line Rider.

**Play: https://jessedavies.github.io/sledline/**

Draw from the blue start point, then press Enter to race.

On a phone or tablet, draw with one finger and hold near the edge to keep going down the mountain. Pause at the end of a line to straighten it, and use two fingers to move and zoom.

Turn on **soft landings** with the parachute button next to the rider count (or press P while drawing). Riders who drop a long way then open a parachute instead of wiping out. Each one lasts 2 seconds, so it breaks the fall without slowing the race. After it packs away there's a 2-second wait before another can open. The setting is remembered.

Turn on **random events** with the mountain button next to it (or press V while drawing). Each race then gets one surprise, sometimes two:

- **Avalanche:** a wall of snow breaks loose behind the pack and chases it down. It's a little quicker than whoever it's chasing, so stragglers get buried and riders who keep their speed up get away.
- **Evil snowman:** pops up on your line ahead of the leader, flattens anyone who rides into its lane, and throws snowballs that knock riders back without ending their race. It melts after about 14 seconds.
- **Snowstorm:** the snow comes in sideways and the view closes in. Gusts push airborne riders across the lane and a headwind slows everyone a touch.

Events come from the race's seed, so a replay shows the same avalanche. They're off by default so test rides stay predictable while you build.

**The riders remember.** The same riders race every mountain, and each keeps a record: races, wins, podiums, wipeouts and their last five results. Your pick's record shows on the standings while you choose, the countdown opens with a storyline ("Pia goes for 3 in a row"), and riders earn titles like *the Champ* or *Crash magnet*. Rename your pick from the results card (the pencil next to their name); the record stays with them.

**Second chance.** If your pick wipes out, you have 8 seconds to back one of the riders who were behind them: tap them, tap their row in the standings, or press B for the rider on camera. A backup earns half the usual bonus.

Lines that start at the blue start point get a short flush run-off from the start deck, so a wobble in the first stroke can't trip the pack.

**Race coverage.** A one-line commentary calls lead changes, your rider climbing the field, big air and pile-ups. The standings show how close your rider is ("0.4s back, closing!", "neck and neck"). The **Director** camera (press C until it shows) cuts to the best thing happening: a battle for the lead, your rider overtaking, a long jump, a pile-up. Close finishes slow down for the line and get a photo-finish banner with the margin. The results card offers a slow-motion **replay** of the race's best moment; races are seeded, so the replay re-runs the real race exactly.

**Today's mountain** (the calendar button, or D) is the same for everyone each day. Race it and Share posts a spoiler-free result with your streak. On any other mountain, Share sends a link with your whole route in it: your friend opens it with your lines drawn and your score to beat, and your route stays marked as a dashed ghost while they draw their own. Links work without a server: the route is packed into the part of the URL after `#` (around 700 characters for a full course).

During a race the camera follows the leading rider who is still upright. Press ← and → to switch to the rider behind or ahead, and ↑ to go back to the leader. On touch, tap a rider to watch them and tap them again to let go.

## Run it locally

```sh
npm ci
npm run dev
```

`npm test` runs the route, physics and rider tests. With the dev server on port 5240, `npm run check:touch` plays the game with emulated touch on phone and tablet sizes. Every push to `main` is tested, built and deployed to GitHub Pages.
