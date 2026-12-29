// ==UserScript==
// @name              全网VIP视频解析（精简可用版）
// @namespace         video_vip
// @version           3.5.0
// @description       全网VIP视频免费破解去广告，支持爱奇艺、腾讯、优酷、芒果、哔哩哔哩等主流视频网站VIP视频解析，适配桌面端和移动端【脚本长期维护更新，完全免费，无广告，仅限学习交流！】
// @license           GPL-3.0 License
// @include           *://v.qq.com/x/page/*
// @include           *://v.qq.com/x/cover/*
// @include           *://v.qq.com/tv/*
// @include           *://*.iqiyi.com/v_*
// @include           *://*.iqiyi.com/a_*
// @include           *://*.iqiyi.com/w_*
// @include           *://*.iq.com/play/*
// @include           *://*.youku.com/v_*
// @include           *://*.youku.com/video*
// @include           *://*.youku.com/*?vid=*
// @include           *://*.mgtv.com/b/*
// @include           *://*.tudou.com/v_*
// @include           *://tv.sohu.com/v/*
// @include           *://*.bilibili.com/video/*
// @include           *://*.bilibili.com/bangumi/play/*
// @include           *://v.pptv.com/show/*
// @include           *://vip.pptv.com/show/*
// @include           *://www.wasu.cn/Play/show/*
// @include           *://*.le.com/ptv/vplay/*
// @include           *://*.acfun.cn/v/*
// @include           *://*.acfun.cn/bangumi/*
// @include           *://*.1905.com/play/*
// @include           *://m.v.qq.com/x/m/*
// @include           *://m.v.qq.com/*
// @include           *://m.iqiyi.com/*
// @include           *://m.iqiyi.com/v_*
// @include           *://m.youku.com/video/*
// @include           *://m.youku.com/alipay_*
// @include           *://m.mgtv.com/b/*
// @include           *://m.tv.sohu.com/v/*
// @include           *://m.tv.sohu.com/album/*
// @include           *://m.pptv.com/show/*
// @include           *://m.bilibili.com/anime/*
// @include           *://m.bilibili.com/video/*
// @include           *://m.bilibili.com/bangumi/play/*
// @require           https://cdn.jsdmirror.com/npm/jquery@3.7.1/dist/jquery.min.js
// @grant             GM_addStyle
// @grant             GM_openInTab
// @grant             GM_getValue
// @grant             GM_setValue
// @charset		      UTF-8
// @compatible        firefox
// @compatible        chrome
// @compatible        opera safari edge
// ==/UserScript==

const util = (function () {
    let mediaCleanerStarted = false;
    let mediaPlayBlocked = false;

    function stopMedia(media) {
        if (!media) {
            return;
        }
        try {
            media.pause();
        } catch (e) {
        }
        try {
            media.autoplay = false;
            media.loop = false;
            media.muted = true;
            media.defaultMuted = true;
            media.volume = 0;
            media.playbackRate = 1;
            media.removeAttribute("autoplay");
            media.removeAttribute("src");
            media.srcObject = null;
            media.querySelectorAll("source").forEach((node) => node.remove());
            if (media.currentSrc || media.srcObject || media.querySelector("source")) {
                media.load();
            }
        } catch (e) {
        }
    }

    function mutePageMedia(root = document) {
        if (!root || !root.querySelectorAll) {
            return;
        }
        root.querySelectorAll("video, audio").forEach((media) => stopMedia(media));
    }

    function blockNativeMediaPlayback() {
        if (mediaPlayBlocked || !window.HTMLMediaElement) {
            return;
        }
        mediaPlayBlocked = true;
        const rawPlay = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
            stopMedia(this);
            return Promise.resolve();
        };
        document.addEventListener("play", (event) => {
            if (event.target instanceof HTMLMediaElement) {
                stopMedia(event.target);
            }
        }, true);
        document.addEventListener("playing", (event) => {
            if (event.target instanceof HTMLMediaElement) {
                stopMedia(event.target);
            }
        }, true);
        HTMLMediaElement.prototype.play.toString = () => rawPlay.toString();
    }

    function reomveVideo() {
        if (mediaCleanerStarted) {
            mutePageMedia();
            return;
        }
        mediaCleanerStarted = true;
        blockNativeMediaPlayback();
        mutePageMedia();
        // Slower safety sweep: the play hook and MutationObserver already stop media promptly.
        setInterval(() => {
            mutePageMedia();
        }, 1500);
        const target = document.documentElement || document.body;
        if (!target || !window.MutationObserver) {
            return;
        }
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                if (mutation.type === "attributes" && mutation.target instanceof Element) {
                    if (mutation.target.matches("video, audio")) {
                        stopMedia(mutation.target);
                        return;
                    }
                }
                mutation.addedNodes.forEach((node) => {
                    if (!(node instanceof Element)) {
                        return;
                    }
                    if (node.matches && node.matches("video, audio")) {
                        stopMedia(node);
                        return;
                    }
                    mutePageMedia(node);
                });
            });
        });
        observer.observe(target, {childList: true, subtree: true, attributes: true, attributeFilter: ["src", "autoplay"]});
    }

    return {
        findTargetEle(selector) {
            return new Promise((resolve, reject) => {
                const el = document.querySelector(selector);
                if (el) {
                    resolve(el);
                    return;
                }
                let tryTime = 0;
                const maxTryTime = 120;
                const timer = setInterval(() => {
                    const el = document.querySelector(selector);
                    if (el) {
                        clearInterval(timer);
                        resolve(el);
                        return;
                    }
                    if ((++tryTime) === maxTryTime) {
                        clearInterval(timer);
                        reject(new Error('findTargetEle timeout: ' + selector));
                    }
                }, 500);
            });
        },
        reomveVideo: () => reomveVideo(),
        urlChangeReload() {
            let oldHref = window.location.href;
            let interval = setInterval(() => {
                let newHref = window.location.href;
                if (oldHref !== newHref) {
                    oldHref = newHref;
                    clearInterval(interval);
                    window.location.reload();
                }
            }, 1000);
        }
    };
})();

const superVip = (function () {

    const _CONFIG_ = {
        isMobile: navigator.userAgent.match(/(Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini)/i),
        currentPlayerNode: null,
        vipBoxId: 'vip_jx_box' + Math.ceil(Math.random() * 100000000),
        iframeWrapperClass: 'vip_jx_iframe_wrapper',
        flag: "flag_vip",
        autoPlayerKey: "auto_player_key" + window.location.host,
        autoPlayerVal: "auto_player_value_" + window.location.host,
        manualPicked: false,
        cleanupTimer: null,
        fullscreenCleanupBound: false,
        activeIndex: 0,
        attemptId: 0,
        switchTimer: null,
        countdownTimer: null,
        switchDelayTimer: null,
        switchTried: {},
        // Track the parsed iframe so in-site video switches (SPA / in-place episode swaps) rebuild it.
        playerShown: false,
        parsedHref: null,
        lastWatchHref: null,
        navDebounceTimer: null,
        replaceTimer: null,
        lossObserver: null,
        responseTimeout: 15000,
        videoParseList: [
            {"name": "臻享解析", "type": "1,3", "url": "https://aibox.eu.org/?url="},
            {"name": "LX解析", "type": "1,3", "url": "https://jx.lxyy.club/index.php?url="},
            {"name": "TXNQ解析", "type": "1,3", "url": "https://bfq.txnp.cn/player?url="},
            {"name": "789解析", "type": "1,3", "url": "https://jiexi.789jiexi.com/?url="},
            {"name": "麒麟解析", "type": "1,3", "url": "https://free.maccms.xyz/?url="},
        ],
        playerContainers: [
            {
                host: "v.qq.com",
                container: "#mod_player,#player-container,.container-player",
                name: "Default",
                displayNodes: ["#mask_layer", ".mod_vip_popup", "#mask_layer", ".panel-tip-pay"]
            },
            {
                host: "m.v.qq.com",
                container: ".mod_player,#player",
                name: "Default",
                displayNodes: [".mod_vip_popup", "[class^=app_],[class^=app-],[class*=_app_],[class*=-app-],[class$=_app],[class$=-app]", "div[dt-eid=open_app_bottom]", "div.video_function.video_function_new", "a[open-app]", "section.mod_source", "section.mod_box.mod_sideslip_h.mod_multi_figures_h,section.mod_sideslip_privileges,section.mod_game_rec"]
            },

            {host: "w.mgtv.com", container: "#mgtv-player-wrap", name: "Default", displayNodes: []},
            {host: "www.mgtv.com", container: "#mgtv-player-wrap", name: "Default", displayNodes: []},
            {
                host: "m.mgtv.com",
                container: ".video-area",
                name: "Default",
                displayNodes: ["div.adFixedContain,div.ad-banner,div.m-list-graphicxcy.fstp-mark", "div[class^=mg-app],div#comment-id.video-comment div.ft,div.bd.clearfix,div.v-follower-info", "div.ht.mgui-btn.mgui-btn-nowelt", "div.personal", "div[data-v-41c9a64e]"]
            },
            {host: "www.bilibili.com", container: "#player_module,#bilibiliPlayer,#bilibili-player", name: "Default", displayNodes: []},
            {host: "m.bilibili.com", container: ".player-wrapper,.player-container,.mplayer", name: "Default", displayNodes: []},
            {host: "www.iqiyi.com", container: "#areaLeftContainer,#outlayer,.iqp-player-videolayer", name: "Default", displayNodes: ["#playerPopup", "#vipCoversBox" ,"div.iqp-player-vipmask", "div.iqp-player-paymask","div.iqp-player-loginmask", "div[class^=qy-header-login-pop]",".covers_cloudCover__ILy8R","#videoContent > div.loading_loading__vzq4j",".iqp-player-guide","#player-loading-layer",".player_outer_video"], cleanupNodes: ["#player-loading-layer",".player_outer_video"]},
            {
                host: "m.iqiyi.com",
                container: ".m-video-player-wrap, .iqp-player-videolayer",
                name: "Default",
                displayNodes: ["div.m-iqyGuide-layer", "a[down-app-android-url]", "div.iqp-player-vipmask", ".loading_loading__vzq4j","[name=m-extendBar]", "[class*=ChannelHomeBanner]", "section.m-hotWords-bottom"]
            },
            {host: "www.iq.com", container: ".intl-video-wrap", name: "Default", displayNodes: []},
            {host: "v.youku.com", container: ".player-container,#ykPlayer,#playerMouseWheel", name: "Default", displayNodes: ["#iframaWrapper","#video_side_cashier",".secondary-container.video_side_cashier_wrapper","#youku-dashboard"], cleanupNodes: ["#youku-dashboard > div.kui-dashboard-dashboard-panel","#youku-dashboard > div.kui-dashboard-dashboard-background","#youku-dashboard > div.kui-dashboard-bar-container","#youku-dashboard > div.kui-dashboard-timer-container","#video_side_cashier",".secondary-container.video_side_cashier_wrapper"]},
            {host: "m.youku.com", container: "#playerMouseWheel,.h5-detail-player", name: "Default", displayNodes: []},
            {host: "tv.sohu.com", container: "#player", name: "Default", displayNodes: []},
            {host: "film.sohu.com", container: "#playerWrap", name: "Default", displayNodes: []},
            {host: "www.le.com", container: "#le_playbox", name: "Default", displayNodes: []},
            {host: "video.tudou.com", container: ".td-playbox", name: "Default", displayNodes: []},
            {host: "v.pptv.com", container: "#pptv_playpage_box", name: "Default", displayNodes: []},
            {host: "vip.pptv.com", container: ".w-video", name: "Default", displayNodes: []},
            {host: "www.wasu.cn", container: "#flashContent", name: "Default", displayNodes: []},
            {host: "www.acfun.cn", container: "#player", name: "Default", displayNodes: []},
            {host: "vip.1905.com", container: "#player,#vodPlayer", name: "Default", displayNodes: []},
            {host: "www.1905.com", container: "#player,#vodPlayer", name: "Default", displayNodes: []},
        ]
    };

    function sourceIndex(value) {
        const idx = Number(value);
        return Number.isInteger(idx) && idx >= 0 && idx < _CONFIG_.videoParseList.length ? idx : 0;
    }

    function buildPlayerFrameLayout({isMobile, containerRect = {}, containerStyle = {}, viewportHeight = 0}) {
        const parsePixelValue = (value) => {
            const parsedValue = Number.parseFloat(value);
            return Number.isFinite(parsedValue) ? parsedValue : 0;
        };

        if (!isMobile) {
            return {
                containerStyles: {
                    overflow: "hidden"
                },
                wrapperStyles: {
                    position: "absolute",
                    top: "0",
                    left: "0",
                    width: "100%",
                    height: "100%",
                    background: "#000",
                    overflow: "hidden",
                    zIndex: "2147483646"
                },
                iframeStyles: {
                    width: "100%",
                    height: "100%",
                    border: "none",
                    display: "block",
                    background: "#000"
                }
            };
        }

        const width = parsePixelValue(containerRect.width);
        const height = parsePixelValue(containerRect.height);
        const paddingTop = parsePixelValue(containerStyle.paddingTop);
        const ratioHeight = width > 0 ? Math.round((width * 9) / 16) : 0;
        const fallbackViewportHeight = viewportHeight > 0 ? Math.round(viewportHeight * 0.32) : 180;
        const rawHeight = height || paddingTop || ratioHeight || fallbackViewportHeight;
        const maxHeight = viewportHeight > 0 ? Math.max(220, Math.round(viewportHeight * 0.7)) : rawHeight;
        const resolvedHeight = Math.max(180, Math.min(rawHeight, maxHeight));
        const usesPaddingAspect = width > 0 && paddingTop > 0 && (paddingTop / width) > 0.25;

        return {
            containerStyles: {
                overflow: "hidden",
                height: "auto",
                minHeight: `${resolvedHeight}px`,
                ...(usesPaddingAspect ? {paddingTop: "0"} : {})
            },
            wrapperStyles: {
                position: "relative",
                display: "block",
                width: "100%",
                minHeight: `${resolvedHeight}px`,
                aspectRatio: "16 / 9",
                background: "#000",
                overflow: "hidden",
                zIndex: "2147483646"
            },
            iframeStyles: {
                position: "absolute",
                inset: "0",
                width: "100%",
                height: "100%",
                border: "none",
                display: "block",
                background: "#000"
            }
        };
    }

    function applyInlineStyles(element, styles) {
        Object.entries(styles || {}).forEach(([propertyName, propertyValue]) => {
            if (propertyValue === undefined || propertyValue === null || propertyValue === "") {
                return;
            }
            element.style[propertyName] = propertyValue;
        });
    }

    const _SITE_NAMES = '爱奇艺|腾讯视频|腾讯|优酷|芒果TV|芒果|哔哩哔哩|bilibili|B站|搜狐视频|搜狐|乐视视频|乐视|PPTV聚力|PPTV|1905电影网|1905|土豆网|土豆|风行网|风行|西瓜视频|咪咕视频|咪咕|AcFun';
    const _SITE_NAME_RE = new RegExp('(?:^|[\\s\\-_：:|｜，,。·]+)(?:' + _SITE_NAMES + ')(?=$|[\\s\\-_：:|｜，,。·]+)', 'gi');
    const _SITE_LEAD_RE = new RegExp('^(?:' + _SITE_NAMES + ')+', 'i');
    const _SITE_TAIL_RE = new RegExp('(?:[\\s\\-_：:|｜]+|^)(?:' + _SITE_NAMES + ')$', 'i');
    const _SITE_WORD_RE = new RegExp('^(?:' + _SITE_NAMES + ')$', 'i');

    function cleanVideoTitle(t) {
        t = (t || '').replace(/[《》【】「」]/g, '')
            .replace(_SITE_NAME_RE, ' ')
            .replace(_SITE_LEAD_RE, '')
            .replace(_SITE_TAIL_RE, '')
            .replace(/在线观看|高清正版|免费观看|完整版|正片|预告|全集/g, '');
        const parts = t.split(/[-_\s（(|｜]/)
            .map(s => s.replace(/第.+[集季部]/, '').trim())
            .filter(Boolean);
        return parts.find(p => p.length >= 2 && !_SITE_WORD_RE.test(p) && !/第\d{1,8}[集期话季]/.test(p)) || parts[0] || '';
    }

    function readVideoTitle() {
        const PRECISE = {
            'qq.com': '.intro-title[title], .video-title[title], .player-title',
            'iqiyi.com': '[data-ai-entity="视频名称、主标题"], [data-ai-entity*="主标题"], .album-head-title, [class*="meta_title"]',
            'iq.com': '[data-ai-entity="视频名称、主标题"], [data-ai-entity*="主标题"]',
            'youku.com': '.video-title, a[data-pb-txid="pg_playlist_title"][title]',
            'mgtv.com': 'h2[class*="mgtv-player-aside-info__title"][title]',
            'bilibili.com': '[class*="mediaTitle"][title]',
            'sohu.com': 'a[data-pb-txid="pg_playlist_title"][title]'
        };
        const hn = location.hostname;
        for (const key of Object.keys(PRECISE)) {
            if (!hn.includes(key)) continue;
            for (const sel of PRECISE[key].split(',')) {
                const el = document.querySelector(sel.trim());
                if (!el) continue;
                const t = (el.getAttribute('title') || el.getAttribute('content') || el.textContent || '').trim();
                if (t && cleanVideoTitle(t)) return {title: cleanVideoTitle(t), trusted: true};
            }
        }
        const og = document.querySelector('meta[property="og:title"]');
        if (og) {
            const t = (og.getAttribute('content') || og.textContent || '').trim();
            if (t && cleanVideoTitle(t)) return {title: cleanVideoTitle(t), trusted: true};
        }
        const h1 = document.querySelector('h1');
        if (h1) {
            const t = (h1.textContent || '').trim();
            if (t && cleanVideoTitle(t)) return {title: cleanVideoTitle(t), trusted: false};
        }
        return {title: cleanVideoTitle(document.title), trusted: false};
    }


    class BaseConsumer {
        constructor() {
            this.parse = () => {
                util.findTargetEle('body')
                    .then((container) => this.preHandle(container))
                    .then((container) => this.generateElement(container))
                    .then((container) => this.bindEvent(container))
                    .then((container) => this.autoPlay(container))
                    .then((container) => this.postHandle(container));
            }
        }

        preHandle(container) {
            [...new Set(((_CONFIG_.currentPlayerNode.displayNodes || []).concat(_CONFIG_.currentPlayerNode.cleanupNodes || [])).filter(Boolean))].forEach((selector) => {
                document.querySelectorAll(selector).forEach((obj) => {
                    obj.style.setProperty("display", "none", "important");
                    obj.style.setProperty("opacity", "0", "important");
                    obj.style.setProperty("pointer-events", "none", "important");
                });
            });
            return new Promise((resolve, reject) => resolve(container));
        }

        generateElement(container) {
            const rootId = _CONFIG_.vipBoxId;
            _CONFIG_.activeIndex = sourceIndex(GM_getValue(_CONFIG_.autoPlayerVal, 0));
            GM_addStyle(`
#${rootId}.vipx-root{position:fixed;right:20px;bottom:20px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-end;gap:10px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif;color:#e2e8f0;line-height:1.4;text-align:left;}
#${rootId} *{box-sizing:border-box;}
#${rootId} button{font-family:inherit;appearance:none;-webkit-appearance:none;}
#${rootId} button:focus-visible{outline:2px solid #a5b4fc;outline-offset:2px;}
#${rootId} .vipx-panel{position:absolute;right:0;bottom:calc(100% + 10px);width:min(336px,calc(100vw - 24px));padding:14px;border-radius:18px;background:linear-gradient(160deg,rgba(30,41,59,.97),rgba(15,23,42,.98));border:1px solid rgba(148,163,184,.22);box-shadow:0 24px 60px rgba(2,6,23,.55),inset 0 1px 0 rgba(255,255,255,.06);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);opacity:0;visibility:hidden;transform:translateY(10px) scale(.97);transform-origin:bottom right;transition:opacity .18s ease,transform .18s ease,visibility .18s;pointer-events:none;}
#${rootId}.open .vipx-panel{opacity:1;visibility:visible;transform:translateY(0) scale(1);pointer-events:auto;}
#${rootId} .vipx-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;}
#${rootId} .vipx-title{font-size:14px;font-weight:700;line-height:1.25;color:#f8fafc;}
#${rootId} .vipx-head-actions{display:flex;gap:6px;flex:0 0 auto;}
#${rootId} .vipx-icon-btn{height:30px;min-width:30px;padding:0 9px;border-radius:9px;border:1px solid rgba(148,163,184,.22);background:rgba(30,41,59,.82);color:#cbd5e1;font-size:11px;font-weight:700;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background .15s ease,border-color .15s ease,color .15s ease,transform .15s ease;}
#${rootId} .vipx-icon-btn:hover{color:#fff;border-color:rgba(129,140,248,.65);background:rgba(67,56,202,.35);}
#${rootId} .vipx-icon-btn.on{color:#fff;border-color:transparent;background:linear-gradient(135deg,#4f46e5,#7c3aed);box-shadow:0 4px 12px rgba(99,102,241,.4);}
#${rootId} .vipx-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
#${rootId} .vipx-source{height:36px;padding:0 6px;border-radius:10px;border:1px solid rgba(148,163,184,.18);background:rgba(30,41,59,.72);color:#cbd5e1;font-size:12px;font-weight:600;line-height:1;cursor:pointer;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;transition:background .15s ease,border-color .15s ease,color .15s ease,transform .15s ease,opacity .15s ease;}
#${rootId} .vipx-source:hover{color:#fff;border-color:rgba(129,140,248,.75);background:rgba(67,56,202,.32);transform:translateY(-1px);}
#${rootId} .vipx-source.selected{color:#fff;border-color:rgba(167,139,250,.9);background:linear-gradient(135deg,rgba(99,102,241,.58),rgba(168,85,247,.44));box-shadow:0 6px 18px rgba(99,102,241,.25),inset 0 1px 0 rgba(255,255,255,.15);}
#${rootId} .vipx-source.tried:not(.selected){opacity:.42;}
#${rootId} .vipx-status{display:flex;align-items:center;gap:8px;min-height:36px;margin-top:12px;padding:8px 10px;border-radius:11px;background:rgba(15,23,42,.68);border:1px solid rgba(148,163,184,.14);font-size:11.5px;color:#cbd5e1;line-height:1.45;}
#${rootId} .vipx-dot{width:8px;height:8px;border-radius:50%;background:#64748b;flex:0 0 auto;box-shadow:0 0 0 3px rgba(100,116,139,.15);}
#${rootId}[data-state="loading"] .vipx-dot{background:#38bdf8;box-shadow:0 0 0 3px rgba(56,189,248,.18);animation:vipx-pulse 1s ease-in-out infinite;}
#${rootId}[data-state="success"] .vipx-dot{background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.16);}
#${rootId}[data-state="error"] .vipx-dot{background:#fb7185;box-shadow:0 0 0 3px rgba(251,113,133,.16);}
#${rootId} .vipx-status-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
#${rootId} .vipx-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:10px;}
#${rootId} .vipx-ghost{padding:5px 9px;border-radius:8px;border:1px solid rgba(148,163,184,.2);background:transparent;color:#94a3b8;font-size:11px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease;}
#${rootId} .vipx-ghost:hover{color:#e2e8f0;border-color:rgba(129,140,248,.55);background:rgba(99,102,241,.12);}
#${rootId} .vipx-fab{height:42px;padding:0 20px;border:none;border-radius:999px;background:linear-gradient(135deg,#4f46e5,#7c3aed 52%,#db2777);color:#fff;font-size:14px;font-weight:700;letter-spacing:1px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 12px 30px rgba(79,70,229,.45),inset 0 1px 0 rgba(255,255,255,.25);transition:transform .15s ease,box-shadow .15s ease;}
#${rootId} .vipx-fab:hover{transform:translateY(-2px);box-shadow:0 16px 36px rgba(79,70,229,.55),inset 0 1px 0 rgba(255,255,255,.28);}
@keyframes vipx-pulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.35;transform:scale(.75);}}
@media (max-width:520px){
#${rootId}.vipx-root{right:12px;bottom:12px;}
#${rootId} .vipx-panel{width:calc(100vw - 24px);padding:13px;}
#${rootId} .vipx-source{height:40px;font-size:13px;}
#${rootId} .vipx-fab{height:46px;padding:0 22px;font-size:15px;}
}
@media (prefers-reduced-motion:reduce){
#${rootId} .vipx-panel,#${rootId} .vipx-fab,#${rootId} .vipx-source,#${rootId} .vipx-icon-btn{transition:none;}
#${rootId} .vipx-dot{animation:none !important;}
}
`);
            const listHtml = _CONFIG_.videoParseList.map((item, index) => {
                const shortName = item.name.replace(/解析$/, '');
                const selected = index === _CONFIG_.activeIndex ? ' selected' : '';
                return `<button type="button" class="vipx-source${selected}" data-index="${index}" title="${item.name}">${shortName}</button>`;
            }).join('');
            const autoPlay = !!GM_getValue(_CONFIG_.autoPlayerKey, null);
            $(container).append(`
                <div id="${rootId}" class="vipx-root" data-state="idle">
                    <div class="vipx-panel" role="dialog" aria-label="解析源">
                        <div class="vipx-head">
                            <div class="vipx-title">解析源</div>
                            <div class="vipx-head-actions">
                                <button type="button" class="vipx-icon-btn${autoPlay ? ' on' : ''}" id="vip_auto" title="自动解析">自动</button>
                                <button type="button" class="vipx-icon-btn" id="vip_reload" title="重新加载" aria-label="重新加载">↻</button>
                            </div>
                        </div>
                        <div class="vipx-grid">${listHtml}</div>
                        <div class="vipx-status"><span class="vipx-dot"></span><span class="vipx-status-text" id="vipx-status-text">就绪</span></div>
                        <div class="vipx-foot">
                            <button type="button" class="vipx-ghost" id="vipx-popup" title="在新窗口打开">新窗口</button>
                        </div>
                    </div>
                    <button type="button" class="vipx-fab" id="vipx-fab" aria-expanded="false" title="破解">破解</button>
                </div>`);
            return Promise.resolve(container);
        }

        uiRoot() {
            return document.getElementById(_CONFIG_.vipBoxId);
        }

        setStatus(state, text) {
            const root = this.uiRoot();
            if (!root) return;
            root.dataset.state = state;
            const label = root.querySelector('#vipx-status-text');
            if (label) label.textContent = text;
        }

        setPanel(open) {
            const root = this.uiRoot();
            if (!root) return;
            root.classList.toggle('open', open);
            const fab = root.querySelector('#vipx-fab');
            if (fab) fab.setAttribute('aria-expanded', open ? 'true' : 'false');
        }

        refreshSourceButtons() {
            const root = this.uiRoot();
            if (!root) return;
            root.querySelectorAll('.vipx-source').forEach((btn) => {
                const idx = Number(btn.dataset.index);
                btn.classList.toggle('selected', idx === _CONFIG_.activeIndex);
                btn.classList.toggle('tried', !!_CONFIG_.switchTried[idx]);
            });
        }

        clearWatchdog() {
            if (_CONFIG_.switchTimer) {
                clearTimeout(_CONFIG_.switchTimer);
                _CONFIG_.switchTimer = null;
            }
            if (_CONFIG_.countdownTimer) {
                clearInterval(_CONFIG_.countdownTimer);
                _CONFIG_.countdownTimer = null;
            }
            if (_CONFIG_.switchDelayTimer) {
                clearTimeout(_CONFIG_.switchDelayTimer);
                _CONFIG_.switchDelayTimer = null;
            }
        }

        handleSourceTimeout(attemptId, name) {
            if (attemptId !== _CONFIG_.attemptId) return;
            this.clearWatchdog();
            const list = _CONFIG_.videoParseList;
            let next = -1;
            for (let step = 1; step <= list.length; step++) {
                const idx = (_CONFIG_.activeIndex + step) % list.length;
                if (!_CONFIG_.switchTried[idx]) {
                    next = idx;
                    break;
                }
            }
            if (next < 0) {
                this.setStatus('error', `「${name}」响应超时，全部解析源均未响应`);
                return;
            }
            this.setStatus('loading', `「${name}」响应超时，自动切换至「${list[next].name}」`);
            _CONFIG_.switchDelayTimer = setTimeout(() => {
                _CONFIG_.switchDelayTimer = null;
                if (attemptId !== _CONFIG_.attemptId) return;
                this.showPlayerWindow(next, {keepTried: true});
            }, 700);
        }

        reloadCurrentPlayer() {
            this.showPlayerWindow(_CONFIG_.activeIndex);
        }

        bindEvent(container) {
            const root = this.uiRoot();
            if (!root) return Promise.resolve(container);
            const _this = this;
            const fab = root.querySelector('#vipx-fab');
            fab.addEventListener('click', (event) => {
                event.stopPropagation();
                _this.setPanel(!root.classList.contains('open'));
            });
            root.querySelector('#vip_reload').addEventListener('click', (event) => {
                event.stopPropagation();
                _this.reloadCurrentPlayer();
            });
            root.querySelectorAll('.vipx-source').forEach((btn) => {
                btn.addEventListener('click', (event) => {
                    event.stopPropagation();
                    const index = sourceIndex(btn.getAttribute('data-index'));
                    _CONFIG_.manualPicked = true;
                    GM_setValue(_CONFIG_.autoPlayerVal, index);
                    GM_setValue(_CONFIG_.flag, 'true');
                    _this.showPlayerWindow(index);
                });
            });
            root.querySelector('#vipx-popup').addEventListener('click', (event) => {
                event.stopPropagation();
                const index = sourceIndex(_CONFIG_.activeIndex);
                GM_openInTab(_CONFIG_.videoParseList[index].url + encodeURIComponent(window.location.href), {active: true, insert: true, setParent: true});
            });
            document.addEventListener('click', (event) => {
                if (root.classList.contains('open') && !root.contains(event.target)) _this.setPanel(false);
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') _this.setPanel(false);
            });
            return Promise.resolve(container);
        }

        autoPlay(container) {
            const root = this.uiRoot();
            if (!root) return Promise.resolve(container);
            const btn = root.querySelector('#vip_auto');
            btn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (!!GM_getValue(_CONFIG_.autoPlayerKey, null)) {
                    GM_setValue(_CONFIG_.autoPlayerKey, null);
                    btn.classList.remove('on');
                    btn.title = '自动解析：关';
                } else {
                    GM_setValue(_CONFIG_.autoPlayerKey, 'true');
                    btn.classList.add('on');
                    btn.title = '自动解析：开';
                }
                setTimeout(() => window.location.reload(), 200);
            });
            if (!!GM_getValue(_CONFIG_.autoPlayerKey, null)) this.selectPlayer();
            return Promise.resolve(container);
        }

        selectPlayer() {
            let idx = sourceIndex(GM_getValue(_CONFIG_.autoPlayerVal, 0));
            let obj = _CONFIG_.videoParseList[idx];
            if (!obj || !obj.type.includes('1')) return;
            const _this = this;
            setTimeout(() => {
                if (_CONFIG_.manualPicked) return;
                idx = sourceIndex(GM_getValue(_CONFIG_.autoPlayerVal, 0));
                obj = _CONFIG_.videoParseList[idx];
                if (!obj || !obj.type.includes('1')) return;
                _this.showPlayerWindow(idx);
            }, 1500);
        }

        showPlayerWindow(index, options = {}) {
            index = sourceIndex(index);
            this.clearWatchdog();
            _CONFIG_.playerShown = false;
            this.setPanel(false);
            _CONFIG_.attemptId += 1;
            const attemptId = _CONFIG_.attemptId;
            if (!options.keepTried) _CONFIG_.switchTried = {};
            _CONFIG_.switchTried[index] = true;
            _CONFIG_.activeIndex = index;
            this.refreshSourceButtons();
            const videoObj = _CONFIG_.videoParseList[index];
            if (!videoObj) return;
            this.setStatus('loading', `正在连接「${videoObj.name}」…`);
            util.findTargetEle(_CONFIG_.currentPlayerNode.container)
                .then((container) => {
                    if (attemptId !== _CONFIG_.attemptId) return;
                    const type = videoObj.type;
                    // Encode the page URL: video page links often contain "&" (e.g. cid=...&vid=...),
                    // and an unencoded copy would lose everything after the first "&".
                    const url = videoObj.url + encodeURIComponent(window.location.href);
                    if (!type.includes('1')) return;
                    const cleanupSelectors = [...new Set(((_CONFIG_.currentPlayerNode.displayNodes || []).concat(_CONFIG_.currentPlayerNode.cleanupNodes || [])).filter(Boolean))];
                    const cleanup = () => {
                        cleanupSelectors.forEach((selector) => {
                            document.querySelectorAll(selector).forEach((node) => {
                                node.style.setProperty('display', 'none', 'important');
                                node.style.setProperty('opacity', '0', 'important');
                                node.style.setProperty('pointer-events', 'none', 'important');
                            });
                        });
                    };
                    cleanup();
                    if (_CONFIG_.cleanupTimer) clearInterval(_CONFIG_.cleanupTimer);
                    _CONFIG_.cleanupTimer = setInterval(cleanup, 500);
                    if (!_CONFIG_.fullscreenCleanupBound) {
                        document.addEventListener('fullscreenchange', cleanup);
                        _CONFIG_.fullscreenCleanupBound = true;
                    }
                    const initialRect = container.getBoundingClientRect();
                    const initialStyle = window.getComputedStyle(container);
                    const frameLayout = buildPlayerFrameLayout({
                        isMobile: !!_CONFIG_.isMobile,
                        containerRect: initialRect,
                        containerStyle: {paddingTop: initialStyle.paddingTop},
                        viewportHeight: window.innerHeight || document.documentElement.clientHeight || 0
                    });
                    $(container).empty();
                    util.reomveVideo();
                    if (initialStyle.position === 'static') container.style.position = 'relative';
                    applyInlineStyles(container, frameLayout.containerStyles);
                    const iframeWrapper = document.createElement('div');
                    iframeWrapper.className = _CONFIG_.iframeWrapperClass;
                    applyInlineStyles(iframeWrapper, frameLayout.wrapperStyles);
                    const iframe = document.createElement('iframe');
                    iframe.frameBorder = '0';
                    iframe.allow = 'autoplay; encrypted-media; fullscreen';
                    iframe.allowFullscreen = true;
                    iframe.referrerPolicy = 'no-referrer';
                    applyInlineStyles(iframe, frameLayout.iframeStyles);
                    const timeoutMs = _CONFIG_.responseTimeout;
                    const deadline = Date.now() + timeoutMs;
                    let settled = false;
                    const onReady = () => {
                        if (settled || attemptId !== _CONFIG_.attemptId) return;
                        settled = true;
                        this.clearWatchdog();
                        this.setStatus('success', `「${videoObj.name}」已连接`);
                    };
                    const onFail = () => {
                        if (settled || attemptId !== _CONFIG_.attemptId) return;
                        settled = true;
                        this.handleSourceTimeout(attemptId, videoObj.name);
                    };
                    iframe.addEventListener('load', onReady);
                    iframe.addEventListener('error', onFail);
                    iframe.src = url;
                    iframeWrapper.appendChild(iframe);
                    container.appendChild(iframeWrapper);
                    _CONFIG_.playerShown = true;
                    _CONFIG_.parsedHref = window.location.href;
                    this.observePlayerContainer(container);
                    if (settled) return;
                    const seconds = Math.round(timeoutMs / 1000);
                    this.setStatus('loading', `正在连接「${videoObj.name}」 ${seconds}s`);
                    _CONFIG_.countdownTimer = setInterval(() => {
                        if (settled || attemptId !== _CONFIG_.attemptId) return;
                        const left = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
                        this.setStatus('loading', `正在连接「${videoObj.name}」 ${left}s`);
                    }, 1000);
                    _CONFIG_.switchTimer = setTimeout(onFail, timeoutMs);
                })
                .catch(() => {
                    if (attemptId !== _CONFIG_.attemptId) return;
                    this.handleSourceTimeout(attemptId, videoObj.name);
                });
        }

        /** True while our parse iframe is still attached to the page. */
        isPlayerFrameConnected() {
            const wrapper = document.querySelector('.' + _CONFIG_.iframeWrapperClass);
            return !!(wrapper && wrapper.isConnected && wrapper.querySelector('iframe'));
        }

        /** Watches the player container: if the site re-renders its own player (in-place episode switch), re-parse. */
        observePlayerContainer(container) {
            if (_CONFIG_.lossObserver) {
                try { _CONFIG_.lossObserver.disconnect(); } catch (e) {}
                _CONFIG_.lossObserver = null;
            }
            if (!window.MutationObserver) return;
            try {
                const observer = new MutationObserver(() => {
                    if (!_CONFIG_.playerShown) return;
                    if (this.isPlayerFrameConnected()) return;
                    this.handlePlayerReplaced();
                });
                observer.observe(container, {childList: true, subtree: true});
                _CONFIG_.lossObserver = observer;
            } catch (e) {}
        }

        /**
         * The site swapped its own player into the container (episode/related video switched in place).
         * The URL watcher already covers address changes; here the URL stays the same, so the old href
         * no longer describes what is on screen: reload so the page and parser both start from the
         * address bar state instead of reusing the previous video.
         */
        handlePlayerReplaced() {
            if (!_CONFIG_.playerShown || _CONFIG_.replaceTimer) return;
            _CONFIG_.playerShown = false;
            _CONFIG_.replaceTimer = setTimeout(() => {
                _CONFIG_.replaceTimer = null;
                if (_CONFIG_.playerShown) return;
                const href = window.location.href;
                if (href && href !== _CONFIG_.parsedHref) {
                    this.showPlayerWindow(_CONFIG_.activeIndex);
                } else {
                    window.location.reload();
                }
            }, 600);
        }

        /** Rebuilds the parse iframe whenever the site navigates to another video without a full reload. */
        watchNavigation() {
            const onChange = () => {
                const href = window.location.href;
                if (href === _CONFIG_.lastWatchHref) return;
                _CONFIG_.lastWatchHref = href;
                if (_CONFIG_.navDebounceTimer) clearTimeout(_CONFIG_.navDebounceTimer);
                _CONFIG_.navDebounceTimer = setTimeout(() => {
                    _CONFIG_.navDebounceTimer = null;
                    if (!_CONFIG_.playerShown) return;
                    if (window.location.href === _CONFIG_.parsedHref) return;
                    this.showPlayerWindow(_CONFIG_.activeIndex);
                }, 350);
            };
            _CONFIG_.lastWatchHref = window.location.href;
            window.addEventListener('popstate', onChange);
            window.addEventListener('hashchange', onChange);
            window.addEventListener('pageshow', (event) => {
                if (event.persisted && _CONFIG_.playerShown) {
                    // Back/forward cache restored a page that still holds the previous parsed iframe.
                    this.showPlayerWindow(_CONFIG_.activeIndex);
                }
            });
            setInterval(() => {
                if (window.location.href !== _CONFIG_.lastWatchHref) {
                    onChange();
                    return;
                }
                if (_CONFIG_.playerShown && !this.isPlayerFrameConnected()) this.handlePlayerReplaced();
            }, 800);
        }

        postHandle(container) {
            this.watchNavigation();
        }

    }

    class DefaultConsumer extends BaseConsumer {
    }

    return {
        start: () => {
            GM_setValue(_CONFIG_.flag, null);
            const migKey = 'wsyzy_idx_migrated_' + window.location.host;
            if (!GM_getValue(migKey, false)) {
                const oldVal = GM_getValue(_CONFIG_.autoPlayerVal, null);
                if (typeof oldVal === 'number' && oldVal >= 0) {
                    GM_setValue(_CONFIG_.autoPlayerVal, oldVal + 1);
                }
                GM_setValue(migKey, true);
            }
            const zxMigKey = 'zx_idx_migrated_' + window.location.host;
            if (!GM_getValue(zxMigKey, false)) {
                const zxOldVal = GM_getValue(_CONFIG_.autoPlayerVal, null);
                if (typeof zxOldVal === 'number' && zxOldVal >= 1) {
                    GM_setValue(_CONFIG_.autoPlayerVal, zxOldVal + 1);
                }
                GM_setValue(zxMigKey, true);
            }
            const cleanIdxMigKey = 'clean5_idx_migrated_' + window.location.host;
            if (!GM_getValue(cleanIdxMigKey, false)) {
                const oldIdx = GM_getValue(_CONFIG_.autoPlayerVal, null);
                if (typeof oldIdx === 'number') {
                    const idxMap = {1: 0, 2: 1, 4: 2, 5: 3, 7: 4};
                    GM_setValue(_CONFIG_.autoPlayerVal, Object.prototype.hasOwnProperty.call(idxMap, oldIdx) ? idxMap[oldIdx] : 0);
                }
                GM_setValue(cleanIdxMigKey, true);
            }
            let mallCase = 'Default';
            let playerNode = _CONFIG_.playerContainers.filter(value => value.host === window.location.host);
            if (playerNode === null || playerNode.length <= 0) {
                console.warn(window.location.host + "该网站暂不支持");
                return;
            }
            _CONFIG_.currentPlayerNode = playerNode[0];
            mallCase = _CONFIG_.currentPlayerNode.name;
            const consumers = { Default: DefaultConsumer };
            const targetConsumer = new (consumers[mallCase] || DefaultConsumer)();
            targetConsumer.parse();
        }
    }

})();

(function () {
    superVip.start();
})();
