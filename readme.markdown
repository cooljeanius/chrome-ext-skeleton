# Chrome Extension Skeleton

Install the runtime dependencies and build the unpacked Manifest V3 extension:

```sh
bundle config set --local without 'development test'
bundle install
bundle exec rake build
```

The build recreates `build/extension`. Open `chrome://extensions`, enable
Developer mode, and select **Load unpacked** with that directory. Rebuild and
reload the extension after changing source files.

Edit `public/manifest.json` for extension metadata, `public/background.js` for
service worker events, and `public/views/popover.html` for the popup. Popup
JavaScript and styles are compiled from `assets/`. The service worker has no DOM
and does not load the popup's JavaScript bundle.

The optional development server can be run with `bundle exec rackup -p 9394`.
