# Sledline

Draw the run, then watch a pack of riders race down it. A 3D sledding toy inspired by Line Rider.

**Play: https://jessedavies.github.io/sledline/**

Draw from the blue start point, then press Enter to race.

On a phone or tablet, draw with one finger and hold near the edge to keep going down the mountain. Pause at the end of a line to straighten it, and use two fingers to move and zoom.

During a race, turn on **Parachutes** (or press P) and riders who drop a long way float down under a canopy instead of wiping out. The setting is remembered.

## Run it locally

```sh
npm ci
npm run dev
```

`npm test` runs the route, physics and rider tests. With the dev server on port 5240, `npm run check:touch` plays the game with emulated touch on phone and tablet sizes. Every push to `main` is tested, built and deployed to GitHub Pages.
