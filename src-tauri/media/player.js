// Runs in an isolated child webview that holds no Tauri permissions, because the
// YouTube and Spotify scripts it loads are third-party code.
//
// Commands arrive from the native side through window.__sideplay.command().
// Events leave through a POST to this page's own origin, which the native side
// validates against a fixed schema before forwarding anything to the shell.
(() => {
  const kind = new URLSearchParams(location.search).get("kind");

  function report(event) {
    fetch("/event", { method: "POST", body: JSON.stringify(event) }).catch(() => {});
  }

  function loadScript(src) {
    const script = document.createElement("script");
    script.src = src;
    script.onerror = () => report({ type: "scriptFailed" });
    document.head.appendChild(script);
  }

  const youtube = () => {
    const STATE = { "-1": "unstarted", 0: "ended", 1: "playing", 2: "paused", 3: "buffering", 5: "cued" };
    let player = null;
    let apiReady = false;
    let playerReady = false;
    let pending = null;
    let queued = [];
    let ticker = null;
    let resumeAfterSuspend = false;
    let volume = 70;

    function snapshot() {
      const playlist = player.getPlaylist ? player.getPlaylist() : null;
      report({
        type: "playback",
        state: STATE[player.getPlayerState()] ?? "unstarted",
        position: player.getCurrentTime() || 0,
        duration: player.getDuration() || 0,
        url: player.getVideoUrl() || null,
        playlistIndex: playlist ? player.getPlaylistIndex() : null,
        playlistLength: playlist ? playlist.length : null,
        volume: player.getVolume(),
        muted: player.isMuted(),
      });
    }

    // Position only changes while playing and only matters while visible, so the
    // timer exists only in that state.
    function updateTicker() {
      const playing = player.getPlayerState() === 1;
      if (playing && document.visibilityState === "visible") {
        ticker ??= setInterval(snapshot, 1000);
      } else if (ticker) {
        clearInterval(ticker);
        ticker = null;
      }
    }

    function apply(load) {
      const start = load.start ?? 0;
      if (load.playlistId) {
        const options = { list: load.playlistId, listType: "playlist", startSeconds: start };
        load.autoplay ? player.loadPlaylist(options) : player.cuePlaylist(options);
      } else {
        const options = { videoId: load.videoId, startSeconds: start };
        load.autoplay ? player.loadVideoById(options) : player.cueVideoById(options);
      }
    }

    function create(load) {
      player = new YT.Player("player", {
        width: "100%",
        height: "100%",
        // fs: 0 hides YouTube's own fullscreen button, which could only fill this small
        // child webview. SIDEPLAY's fullscreen fills the monitor instead.
        playerVars: { playsinline: 1, rel: 0, fs: 0, enablejsapi: 1, origin: location.origin },
        events: {
          onReady: () => {
            playerReady = true;
            player.setVolume(volume);
            apply(load);
            queued.forEach(run);
            queued = [];
            report({ type: "playerReady" });
          },
          onStateChange: () => {
            snapshot();
            updateTicker();
          },
          onError: (e) => report({ type: "error", code: e.data }),
          onAutoplayBlocked: () => report({ type: "autoplayBlocked" }),
        },
      });
    }

    function run(command) {
      switch (command.type) {
        case "load":
          if (playerReady) apply(command);
          else if (!player && apiReady) create(command);
          else pending = command;
          return;
        case "volume":
          volume = command.percent;
          break;
      }
      if (!playerReady) {
        queued.push(command);
        return;
      }
      switch (command.type) {
        case "play":
          player.playVideo();
          break;
        case "pause":
          player.pauseVideo();
          break;
        case "toggle":
          player.getPlayerState() === 1 ? player.pauseVideo() : player.playVideo();
          break;
        case "seek":
          player.seekTo(command.seconds, true);
          snapshot();
          break;
        case "volume":
          player.setVolume(command.percent);
          if (command.percent > 0 && player.isMuted()) player.unMute();
          snapshot();
          break;
        case "next":
          player.nextVideo();
          break;
        case "previous":
          player.previousVideo();
          break;
        case "suspend":
          resumeAfterSuspend = player.getPlayerState() === 1;
          if (resumeAfterSuspend) player.pauseVideo();
          break;
        case "resume":
          if (resumeAfterSuspend) player.playVideo();
          resumeAfterSuspend = false;
          break;
      }
    }

    window.onYouTubeIframeAPIReady = () => {
      apiReady = true;
      report({ type: "apiReady" });
      if (pending) {
        const load = pending;
        pending = null;
        create(load);
      }
    };
    document.addEventListener("visibilitychange", () => player && playerReady && updateTicker());
    loadScript("https://www.youtube.com/iframe_api");
    return run;
  };

  const spotify = () => {
    let api = null;
    let controller = null;
    let pending = null;
    let queued = [];
    let lastReport = 0;
    let lastState = null;

    let generation = 0;

    // Every item gets a fresh embed. The embed keeps its own short-lived Spotify session,
    // and once that goes stale, loading into the old embed shows "couldn't find this
    // item" for every song until SIDEPLAY restarts. A new embed starts a new session.
    function create(load) {
      const mine = ++generation;
      if (controller) {
        try {
          controller.destroy();
        } catch {}
        controller = null;
      }
      lastState = null;
      // The API replaces the element it's given with its iframe, so mount into a new one.
      document.querySelectorAll("#player, iframe").forEach((el) => el.remove());
      const mount = document.createElement("div");
      mount.id = "player";
      document.body.prepend(mount);
      const options = { uri: load.uri, width: "100%", height: "100%" };
      api.createController(mount, options, (created) => {
        if (mine !== generation) {
          // A newer item arrived while this one was being built.
          try {
            created.destroy();
          } catch {}
          return;
        }
        controller = created;
        controller.addListener("ready", () => {
          if (mine !== generation) return;
          report({ type: "playerReady" });
          if (load.autoplay) controller.play();
          queued.forEach(run);
          queued = [];
        });
        controller.addListener("playback_update", ({ data }) => {
          if (mine !== generation) return;
          const state = data.isBuffering ? "buffering" : data.isPaused ? "paused" : "playing";
          // This event is frequent. Forward state changes at once, progress once a second.
          const now = performance.now();
          if (state === lastState && now - lastReport < 1000) return;
          lastState = state;
          lastReport = now;
          report({
            type: "playback",
            state,
            position: data.position / 1000,
            duration: data.duration / 1000,
            url: data.playingURI || null,
            playlistIndex: null,
            playlistLength: null,
            volume: null,
            muted: null,
          });
        });
      });
    }

    function run(command) {
      if (command.type === "load") {
        if (api) {
          // Commands sent while the new embed loads wait for it, not the old one.
          queued = [];
          create(command);
        } else {
          pending = command;
        }
        return;
      }
      if (!controller) {
        queued.push(command);
        return;
      }
      switch (command.type) {
        case "play":
          controller.resume();
          break;
        case "pause":
          controller.pause();
          break;
        case "toggle":
          controller.togglePlay();
          break;
        case "seek":
          controller.seek(Math.round(command.seconds));
          break;
      }
    }

    window.onSpotifyIframeApiReady = (iframeApi) => {
      api = iframeApi;
      report({ type: "apiReady" });
      if (pending) {
        const load = pending;
        pending = null;
        create(load);
      }
    };
    loadScript("https://open.spotify.com/embed/iframe-api/v1");
    return run;
  };

  // SIDEPLAY's own Spotify device, through Spotify's Web Playback SDK. Transport
  // commands go straight to the SDK, which acts at once, and every state change is
  // reported as it happens, so the shell never waits on the Web API for this device.
  const device = () => {
    let waiting = [];
    let player = null;
    let transport = Promise.resolve();

    function applyPlaying(playing) {
      transport = transport
        .then(() => playing ? player.resume() : player.pause())
        .then(() => player.getCurrentState())
        .then((state) => {
          if (state && state.paused === !playing) changed(state);
        })
        .catch(() => report({ type: "deviceProblem", problem: "playback" }));
    }
    // This page is a single pixel in the window's corner; it must not show.
    document.documentElement.style.background = document.body.style.background = "transparent";

    function changed(state) {
      const track = state && state.track_window && state.track_window.current_track;
      if (!track) {
        report({ type: "deviceIdle" });
        return;
      }
      const images = (track.album && track.album.images) || [];
      const image = images.find((i) => (i.width || 0) >= 200) || images[0];
      const disallows = state.disallows || {};
      report({
        type: "deviceState",
        paused: !!state.paused,
        positionMs: state.position || 0,
        durationMs: track.duration_ms || state.duration || 0,
        uri: track.uri || null,
        contextUri: state.context && state.context.uri || null,
        title: track.name || "",
        artists: (track.artists || []).map((a) => a.name).join(", "),
        artwork: image ? image.url : null,
        canNext: !disallows.skipping_next,
        canPrevious: !disallows.skipping_prev,
        shuffle: !!state.shuffle,
        repeat: state.repeat_mode || 0,
      });
    }

    window.onSpotifyWebPlaybackSDKReady = () => {
      player = new Spotify.Player({
        name: "SIDEPLAY",
        volume: 0.7,
        getOAuthToken: (callback) => {
          waiting.push(callback);
          report({ type: "tokenNeeded" });
        },
      });
      const problem = (name) => () => report({ type: "deviceProblem", problem: name });
      player.addListener("ready", ({ device_id }) => report({ type: "deviceReady", deviceId: device_id }));
      player.addListener("not_ready", () => report({ type: "deviceLost" }));
      player.addListener("player_state_changed", changed);
      player.addListener("initialization_error", problem("initialization"));
      player.addListener("authentication_error", problem("authentication"));
      player.addListener("account_error", problem("account"));
      player.addListener("playback_error", problem("playback"));
      player.connect().then((ok) => ok || report({ type: "deviceProblem", problem: "initialization" }));
    };

    loadScript("https://sdk.scdn.co/spotify-player.js");
    return (command) => {
      if (command.type === "token") {
        const callbacks = waiting;
        waiting = [];
        if (command.token) callbacks.forEach((callback) => callback(command.token));
        else report({ type: "deviceProblem", problem: "authentication" });
        return;
      }
      if (!player) return;
      switch (command.type) {
        case "play":
          applyPlaying(true);
          break;
        case "pause":
          applyPlaying(false);
          break;
        case "toggle":
          player.togglePlay();
          break;
        case "next":
          player.nextTrack().catch(() => report({ type: "deviceProblem", problem: "playback" }));
          break;
        case "previous":
          player.previousTrack().catch(() => report({ type: "deviceProblem", problem: "playback" }));
          break;
        case "seek":
          player.seek(Math.round(command.seconds * 1000));
          break;
        case "volume":
          player.setVolume(command.percent / 100);
          break;
      }
    };
  };

  const run = kind === "youtube" ? youtube() : kind === "device" ? device() : spotify();
  window.__sideplay = { command: run };
  report({ type: "pageReady" });
})();
