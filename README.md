# Sledline

Draw the run, then watch a pack of riders race down it. A 3D sledding toy inspired by Line Rider.

**Play: https://jessedavies.github.io/sledline/**

Draw from the blue start point, then press Enter to race.

On a phone or tablet, draw with one finger and hold near the edge to keep going down the mountain. Pause at the end of a line to straighten it, and use two fingers to move and zoom.

Turn on **soft landings** with the parachute button next to the rider count (or press P while drawing). Riders who drop a long way then open a parachute or a hang glider instead of wiping out. Hang gliders sink slower and pick up speed down the hill. The setting is remembered.

During a race the camera follows the leading rider who is still upright. Press ← and → to switch to the rider behind or ahead, and ↑ to go back to the leader. On touch, tap a rider to watch them and tap them again to let go.

## Run it locally

```sh
npm ci
npm run dev
```

`npm test` runs the route, physics and rider tests. With the dev server on port 5240, `npm run check:touch` plays the game with emulated touch on phone and tablet sizes. Every push to `main` is tested, built and deployed to GitHub Pages.
