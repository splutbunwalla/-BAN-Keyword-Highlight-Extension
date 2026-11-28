(() => {
    let KEYWORDS = [], SECONDARYWORDS = [], NAME_MAP = {}, MESSAGES = [], renderList = null;
    let actionMenu = null, scanTimeout = null;
    let restartClickTimer = null;
    let isInitializing = false;
    const PERMA_DUR = "307445734561825";
    let isRacing = false;
    let banQueue = [];
    let isProcessingQueue = false;
    let chatHistory = [];
	let modHistory = [];
    const seenChatLines = new Set();
    const ROLE_WORDS = new Set(['vip', 'admin', 'moderator', 'default', 'leader']);
    const ROLE_PATTERN = '\\b(?:vip|admin|moderator|default|leader)\\b';
    let isEnabled = false;
    const ONLINE_TTL = 60_000; // 60 seconds
    let lastDingTime = 0;
    let lastAlarmTime = 0;
    const DING_COOLDOWN = 1500; // ms, prevents spam
	let isMuted = false;
	let lastAudioWarnTime = 0;
	const AUDIO_WARN_COOLDOWN = 30000; // ms
    let didBootstrap = false;
    let compiledRegex = null;
	let matrixInterval = null;
	let matrixCanvas = null;	
	let customMessages = null;
	let currentLanguage = 'en';
	let lastLogActivityTime = Date.now();
	const INACTIVITY_RELOAD_MS = 15 * 60 * 1000; // 5 minutes
	
    const getServiceId = () => {
        let sid = new URLSearchParams(window.location.search).get('serviceid');
        if (sid) return sid;
        
        try { sid = new URLSearchParams(window.top.location.search).get('serviceid'); } catch(e) {}
        if (sid) return sid;
        
        try { sid = new URLSearchParams(window.parent.location.search).get('serviceid'); } catch(e) {}
        return sid || null;
    };
	
	const AudioContext = window.AudioContext || window.webkitAudioContext;
	let audioCtx = null;

	const updateAudioUI = () => {
		const el = document.getElementById('hh-audio-status');
		if (!el) return;

		if (isMuted) {
			el.textContent = '🔇 Muted';
			el.title = 'Alert sounds are muted in extension settings';
			el.style.background = 'rgba(255, 255, 255, 0.08)';
			el.style.color = '#999';
			el.style.border = '1px solid #444';
			el.style.cursor = 'default';
		} else if (!audioCtx || audioCtx.state !== 'running') {
			el.textContent = '🔇 Click for Audio';
			el.title = 'Browser blocked autoplay — click here or inside the log to enable alert sounds';
			el.style.background = 'rgba(255, 188, 0, 0.18)';
			el.style.color = '#ffbc00';
			el.style.border = '1px solid #ffbc00';
			el.style.cursor = 'pointer';
		} else {
			el.textContent = '🔊 Audio On';
			el.title = 'Alert audio active (click to test sound)';
			el.style.background = 'rgba(0, 255, 136, 0.15)';
			el.style.color = '#00ff88';
			el.style.border = '1px solid #00ff88';
			el.style.cursor = 'pointer';
		}
	};

	const attachAudioUnlockListeners = () => {
		document.addEventListener('pointerdown', primeAudio, true);
		document.addEventListener('click', primeAudio, true);
		document.addEventListener('keydown', primeAudio, true);
	};

	const detachAudioUnlockListeners = () => {
		document.removeEventListener('pointerdown', primeAudio, true);
		document.removeEventListener('click', primeAudio, true);
		document.removeEventListener('keydown', primeAudio, true);
	};

	const primeAudio = async () => {
		if (!AudioContext) return;

		try {
			if (!audioCtx) {
				audioCtx = new AudioContext();
				audioCtx.onstatechange = () => {
					updateAudioUI();
					if (audioCtx && audioCtx.state !== 'running') {
						attachAudioUnlockListeners();
					}
				};
			}

			if (audioCtx.state === 'suspended') {
				await audioCtx.resume();
			}

			updateAudioUI();

			if (audioCtx.state === 'running') {
				detachAudioUnlockListeners();
			}
		} catch (e) {
			// Keep listeners attached until a valid user gesture unlocks audio
		}
	};

	const ensureAudioReady = () => {
		if (audioCtx && audioCtx.state === 'suspended') {
			audioCtx.resume().then(updateAudioUI).catch(() => {});
		}

		if (!audioCtx || audioCtx.state !== 'running') {
			updateAudioUI();
			const now = Date.now();
			if (now - lastAudioWarnTime > AUDIO_WARN_COOLDOWN) {
				lastAudioWarnTime = now;
				showToast('Alert triggered — click the console log to enable audio');
			}
			return false;
		}

		return true;
	};

    const getKeywordText = k => typeof k === 'string' ? k : k.text;

	const initLocalization = async (langSetting) => {
		if (!langSetting || langSetting === 'auto') {
			currentLanguage = chrome.i18n.getUILanguage().split('-')[0];
		} else {
			currentLanguage = langSetting;
		}

		try {
			const url = chrome.runtime.getURL(`_locales/${currentLanguage}/messages.json`);
			const response = await fetch(url);
			customMessages = await response.json();
		} catch (e) {
			console.warn(`Locale ${currentLanguage} not found, using native fallback.`);
			customMessages = null;
		}
	};

	const getI18nMsg = (key, placeholders = []) => {
		if (customMessages && customMessages[key]) {
			let msg = customMessages[key].message;
			if (Array.isArray(placeholders)) {
				placeholders.forEach((p, i) => {
					msg = msg.replace(`$${i + 1}`, p);
				});
			}
			return msg;
		}
		return chrome.i18n.getMessage(key, placeholders);
	};

	const cleanLogText = (rawText) => {
		if (!rawText) return "";
		
		return rawText.split('\n')
			.map(line => {
				let cleaned = line.trim();
				if (!cleaned) return null;
				cleaned = cleaned.replace(/^\[?\d{2}:\d{2}:\d{2}(\.\d{3})?\]?:?\s*/, "");
				cleaned = cleaned.replace(/\s+/g, " ");
				return cleaned.trim();
			})
			.filter(line => line !== null && line.length > 0)
			.join('\n'); 
	};
	
const handleModAction = (type, sid, options = {}) => {
	if (!sid || isNaN(sid)) return;

	const data = NAME_MAP[sid];

	const {
		duration = PERMA_DUR,
		role = 'default',
		name: optionName,
        global = false 
	} = options;

	const fallbackName = getI18nMsg("queue_manual_entry");
	const resolvedName = data?.name ?? optionName ?? fallbackName;

	let cmd = "";

	switch (type) {
		case 'ban':
			cmd = duration === PERMA_DUR ? `ban ${sid}` : `ban ${sid},${duration}`;
            
            // Clipboard logic
            let copyMsg = `${resolvedName} (${sid}) suspended by Server for ${duration} minutes`;
            if (global) {
                copyMsg += ` ALL SERVERS`;
            }
			copyToClipboard(copyMsg);
			break;

		case 'role':
			cmd = `role ${sid},${role}`;
			break;
	}

	safeSendMessage({ action: "PROXY_COMMAND", cmd,	autoSubmit: true });
	showToast(getI18nMsg("toast_sent", [type.toUpperCase()]));
};

	const SERVER_COMMANDS = [
		{ cmd: "countdown", aliases: "", desc: "Set starting lobby countdown (seconds).", params: true },
		{ cmd: "users", aliases: "clients", desc: "List all human clients.", params: false },
		{ cmd: "kick", aliases: "", desc: "Kick a player (requires player-id).", params: true },
		{ cmd: "ban", aliases: "", desc: "Ban a player (user-id, duration).", params: true },
		{ cmd: "unban", aliases: "pardon", desc: "Unban a player (user-id).", params: true },
		{ cmd: "laps", aliases: "", desc: "Change or print the number of laps.", params: true },
		{ cmd: "grid_size", aliases: "", desc: "Set max participants (grid size).", params: true },
		{ cmd: "race_end", aliases: "abandon", desc: "End race without processing results.", params: false },
		{ cmd: "restart_countdown", aliases: "", desc: "Restart the lobby countdown timer.", params: false },
		{ cmd: "role", aliases: "", desc: "Get or set user role (user-id, role).", params: true },
		{ cmd: "race_director", aliases: "", desc: "Print/set auto-assigned director role.", params: true },
		{ cmd: "password", aliases: "", desc: "Set/check password (use 'disabled' to open).", params: true },
		{ cmd: "status", aliases: "", desc: "Print current game server status.", params: false },
		{ cmd: "restart", aliases: "", desc: "Restart the server immediately.", params: false },
		{ cmd: "shutdown", aliases: "", desc: "Request a graceful server shutdown.", params: false },
		{ cmd: "exit", aliases: "quit", desc: "Exit the server application.", params: false },
		{ cmd: "players", aliases: "plrs", desc: "List all connected players.", params: false },
		{ cmd: "bot", aliases: "add_bot", desc: "Add AI players (optional count).", params: true },
		{ cmd: "bots", aliases: "bot_count", desc: "Print or set total number of bots.", params: true },
		{ cmd: "damage", aliases: "", desc: "Change damage settings or list types.", params: true },
		{ cmd: "rules", aliases: "", desc: "List current event rules.", params: false },
		{ cmd: "event", aliases: "", desc: "Print current event settings.", params: false },
		{ cmd: "roles", aliases: "", desc: "List all available roles and admins.", params: false },
		{ cmd: "countdown", aliases: "", desc: "Set starting lobby countdown (seconds).", params: true },
		{ cmd: "cup", aliases: "", desc: "Manage cup settings.", params: true },
		{ cmd: "eventloop", aliases: "el", desc: "Manage event loop settings.", params: true },
	];

	let helpPage = 0;
	const HELP_PER_PAGE = 8;	

	const openHelpWindow = () => {
		const view = document.getElementById('hh-help-view') || createHelpView();
		renderHelpLines();
		view.style.display = 'flex';
	};

	function createHelpView() {
		const el = document.createElement('div');
		el.style.pointerEvents = 'auto'
		el.id = 'hh-help-view';
		el.className = 'hh-chat-view'; 
		el.style.pointerEvents = 'auto'
		el.innerHTML = DOMPurify.sanitize(`
			<div class="hh-panel-header">
				<span class="hh-panel-title">${getI18nMsg("server_commands")}</span>
				<span id="hh-help-close" style="cursor:pointer;color:#ff4444;font-weight:bold;font-size:18px;">✖</span>
			</div>
			<div class="hh-chat-filter-row">
				<input type="text" id="hh-help-search" class="hh-chat-search" placeholder="${getI18nMsg("search_placeholder")}" style="flex-grow:1;">
			</div>
			<div class="hh-chat-content" id="hh-help-content"></div>
			<div class="hh-chat-footer" style="display: flex; justify-content: space-between; align-items: center; padding: 10px;">
				<div id="hh-help-pagination" style="display: flex; align-items: center; gap: 5px;">
					<button id="hh-help-prev" class="hh-tool-btn info" style="margin: 0;">◀</button>
					<span id="hh-help-page-num" style="color: #ccc; min-width: 20px; text-align: center;">1</span>
					<button id="hh-help-next" class="hh-tool-btn info" style="margin: 0;">▶</button>
				</div>
				<span style="font-size: 10px; color: #666; font-style: italic;">${getI18nMsg("message_run")}</span>
			</div>
		`);
		getUIWrapper().appendChild(el);

		el.querySelector('#hh-help-search').oninput = () => { helpPage = 0; renderHelpLines(); };
		el.querySelector('#hh-help-prev').onclick = () => { if(helpPage > 0) { helpPage--; renderHelpLines(); }};
		el.querySelector('#hh-help-next').onclick = () => { helpPage++; renderHelpLines(); };
		el.querySelector('#hh-help-close').onclick = () => el.style.display = 'none';

		return el;
	}	

	function renderHelpLines() {
		const container = document.getElementById('hh-help-content');
		const search = document.getElementById('hh-help-search').value.toLowerCase();
		
		const filtered = SERVER_COMMANDS.filter(c => 
			c.cmd.includes(search) || c.aliases.includes(search) || c.desc.toLowerCase().includes(search)
		);

		const start = helpPage * HELP_PER_PAGE;
		const paginated = filtered.slice(start, start + HELP_PER_PAGE);

		container.innerHTML = '';
		paginated.forEach(c => {
			const line = document.createElement('div');
			line.className = 'hh-mod-line'; 
			line.style.cursor = 'pointer';
			line.innerHTML = DOMPurify.sanitize(`
				<div style="flex-grow:1">
					<strong style="color: var(--hh-accent)">${c.cmd}</strong> 
					<span style="color: #888; font-size: 11px;">${c.aliases ? '('+c.aliases+')' : ''}</span>
					<div style="font-size: 12px; color: #bbb;">${c.desc}</div>
				</div>
				<button class="hh-tool-btn info" style="padding: 2px 8px;">${getI18nMsg("btn_run")}</button>
			`);
			line.onclick = () => {
				if (['ban', 'kick', 'role'].includes(c.cmd)) {
					const input = prompt(getI18nMsg("prompt_params", [c.cmd]));
					if (!input) return;

					const parts = input.split(/[ ,]+/);
					const sid = parts[0];

					if (c.cmd === 'ban') {
						handleModAction('ban', sid, { duration: parts[1] || PERMA_DUR });
					} else if (c.cmd === 'role') {
						handleModAction('role', sid, { role: parts[1] || 'default' });
					} 
					
					return;
				}
				
				const input = c.params ? prompt(getI18nMsg("prompt_params",[c.cmd])) : "";
				if(input) {
					safeSendMessage({ action: "PROXY_COMMAND", cmd: `${c.cmd} ${input}`, autoSubmit: true });
				} else {
					safeSendMessage({ action: "PROXY_COMMAND", cmd: `${c.cmd}`, autoSubmit: true });
				}
				showToast(`Sent: ~${c.cmd}`);
			};
			container.appendChild(line);
		});

		document.getElementById('hh-help-page-num').innerText = `${helpPage + 1}`;
		document.getElementById('hh-help-next').disabled = (start + HELP_PER_PAGE) >= filtered.length;
	}

	const showPlayerContextMenu = (e, player) => {
		if (!actionMenu) {
			actionMenu = document.createElement('div');
			actionMenu.className = 'hh-action-menu';
			document.body.appendChild(actionMenu);
			
			document.addEventListener('click', (e) => {
				 if (actionMenu && !actionMenu.contains(e.target)) {
					 actionMenu.style.display = 'none';
				 }
			});
		}

		const playerMessages = MESSAGES.filter(m => m.text.includes('{player}'));

		let menuHtml = '';
		if (playerMessages.length > 0) {
			menuHtml = playerMessages.map((m, idx) => {
				const displayText = m.label || m.text.replace('{player}', player.name);
				return `<div class="hh-menu-row player-action-item" data-index="${idx}">${displayText}</div>`;
			}).join('');
		} else {
			menuHtml = `<div class="hh-menu-row disabled">${getI18nMsg("submenu_no_messages")}</div>`;
		}

		menuHtml += `<div class="hh-menu-row" id="ctx-btn-close" style="border-top: 1px solid #444; color: #ff4444;">${getI18nMsg("menu_close")}</div>`;
		
		actionMenu.innerHTML = DOMPurify.sanitize(menuHtml);

		actionMenu.style.left = `${e.pageX}px`;
		actionMenu.style.top = `${e.pageY}px`;
		actionMenu.style.display = 'flex';
		actionMenu.style.zIndex = '2147483647';

		actionMenu.querySelectorAll('.player-action-item').forEach(item => {
			item.onclick = () => {
				const index = item.getAttribute('data-index');
				const template = playerMessages[index].text;
				
				const finalMsg = template.replace(/{player}/g, player.name);

				safeSendMessage({
					action: "PROXY_COMMAND", 
					cmd: `message ${finalMsg}`, 
					autoSubmit: true
				});

				showToast(getI18nMsg("toast_sent", [player.name]));
				actionMenu.style.display = 'none';
			};
		});

		const closeBtn = document.getElementById('ctx-btn-close');
		if (closeBtn) {
			closeBtn.onclick = () => {
				actionMenu.style.display = 'none';
			};
		}
	};

	const translateText = async (text, targetLang = 'en') => {
		try {
			const response = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(text)}`);
			const data = await response.json();
			console.log(response, data);
			return data[0].map(x => x[0]).join('');
		} catch (e) {
			return "Translation error.";
		}
	};

	const showTranslationMenu = (e, message, translationDiv) => {
		if (!actionMenu) {
			actionMenu = document.createElement('div');
			actionMenu.className = 'hh-action-menu';
			document.body.appendChild(actionMenu);
			
			document.addEventListener('click', (e) => {
				 if (actionMenu && !actionMenu.contains(e.target)) {
					 actionMenu.style.display = 'none';
				 }
			});
		}

		actionMenu.innerHTML = DOMPurify.sanitize(`
			<div class="hh-menu-row" id="ctx-btn-translate">${getI18nMsg("menu_translate")}</div>
			<div class="hh-menu-row" id="ctx-btn-copy">${getI18nMsg("menu_copy")}</div>
			<div class="hh-menu-row" id="ctx-btn-close">${getI18nMsg("menu_close")}</div>
		`);

		actionMenu.style.display = 'flex'; 
		actionMenu.style.visibility = 'visible';
		actionMenu.style.zIndex = '2147483647'; 


		const menuWidth = actionMenu.offsetWidth || 150;
		const menuHeight = actionMenu.offsetHeight || 100;
		const viewportWidth = window.innerWidth;
		const viewportHeight = window.innerHeight;

		let posX = e.pageX;
		let posY = e.pageY;

		if (e.clientX + menuWidth > viewportWidth) {
			posX = e.pageX - menuWidth;
		}

		if (e.clientY + menuHeight > viewportHeight) {
			posY = e.pageY - menuHeight;
		}

		actionMenu.style.left = `${posX}px`;
		actionMenu.style.top = `${posY}px`;

		const btnTranslate = document.getElementById('ctx-btn-translate');
		const btnClose = document.getElementById('ctx-btn-close');
		const btnCopy = document.getElementById('ctx-btn-copy');

		if (btnTranslate) {
			btnTranslate.onclick = async () => {
				translationDiv.innerText = "Translating...";
				translationDiv.style.display = 'block';
				
				const result = await translateText(message);
				translationDiv.innerText = `[EN]: ${result}`;

				if (translationDiv.id === 'hh-console-translation-tip') {
					setTimeout(() => { 
						translationDiv.style.display = 'none'; 
					}, 12000);
				}

				actionMenu.style.display = 'none';
			};
		}
		
		if( btnCopy) {
			btnCopy.onclick = async () => {
				let text = cleanLogText(message || "")
				const idMatch = text.match(/\b\d{17}\b/);
				if (idMatch && NAME_MAP[idMatch[0]]) text = text.replace("??", NAME_MAP[idMatch[0]].name);
				
				copyToClipboard(text);
				actionMenu.style.display = 'none';
			};
		}

		if (btnClose) {
			btnClose.onclick = () => {
				actionMenu.style.display = 'none';
			};
		}
	};

	function buildChatLine(m) {
		const line = document.createElement('div');
		line.className = 'hh-mod-line'; 
		line.style.flexDirection = 'column';
		line.style.alignItems = 'flex-start';

		const rowMain = document.createElement('div');
		rowMain.className = 'hh-chat-row-main';

		const tsSpan = document.createElement('span');
		tsSpan.className = 'hh-mod-ts';
		tsSpan.textContent = `[${m.timestamp}]`;

		const nameStrong = document.createElement('strong');
		nameStrong.textContent = m.name;

		const msgSpan = document.createElement('span');
		msgSpan.className = 'hh-message-body';
		msgSpan.textContent = m.message;

		rowMain.append(tsSpan, document.createTextNode(' '), nameStrong, document.createTextNode(': '), msgSpan);

		const transDiv = document.createElement('div');
		transDiv.className = 'hh-chat-translation';
		transDiv.style.cssText = 'display:none; color:#00ff88; font-size:11px; padding-left:15px; font-style:italic; white-space: normal;';

		line.append(rowMain, transDiv);

		line.oncontextmenu = (e) => {
			if (!isEnabled) return;
			e.preventDefault();
			e.stopPropagation();
			showTranslationMenu(e, m.message, transDiv);
		};

		return line;
	}

	const openModLog = () => {
		const view = document.getElementById('hh-mod-log-view') || createModView();
		renderModLines();
		view.style.display = 'flex';
	};

	function createModView() {
		const el = document.createElement('div');
		el.id = 'hh-mod-view';
		el.className = 'hh-chat-view';
		el.style.resize = 'both';
		el.style.overflow = 'auto';
		el.style.minWidth = '300px';
		el.style.minHeight = '200px';
		el.style.pointerEvents = 'auto'
		el.innerHTML = DOMPurify.sanitize(`
			<div class="hh-panel-header">
				<div class="hh-header-left">
					<span class="hh-panel-title">${getI18nMsg("mod_panel_title")}</span>
				</div>
				<span id="hh-mod-close" style="cursor:pointer;color:#ff4444;font-weight:bold;font-size:18px;">✖</span>
			</div>
			
			<div class="hh-chat-filter-row">
				<select id="hh-mod-filter-type" class="hh-chat-player-select" style="margin:0; width:100px;">
					<option value="all">${getI18nMsg("mod_filter_all")}</option>
					<option value="KICKED">${getI18nMsg("mod_filter_kick")}</option>
					<option value="BANNED">${getI18nMsg("mod_filter_ban")}</option>
				</select>
				
				<input type="text" id="hh-mod-search" class="hh-chat-search" placeholder="${getI18nMsg("mod_search_placeholder")}" style="margin:0; flex-grow:1;">
				
				<div style="display:flex; align-items:center; gap:5px;">
					<span style="font-size:10px; color:#888;">${getI18nMsg("mod_label_from")}</span>
					<input type="text" id="hh-mod-time-start" class="hh-chat-time-input" placeholder="${getI18nMsg("time_player_holder")}">
					<span style="font-size:10px; color:#888;">${getI18nMsg("mod_label_to")}</span>
					<input type="text" id="hh-mod-time-end" class="hh-chat-time-input" placeholder="${getI18nMsg("time_player_holder2")}">
				</div>
			</div>

			<div class="hh-chat-content" id="hh-mod-content"></div>
			<div class="hh-chat-footer">
				<span id="hh-mod-stats" style="font-size:10px; color:#666;">${getI18nMsg("mod_0_actions")}</span>
				<div style="display:flex; gap:5px;">
					<button id="hh-export-mod" class="hh-tool-btn info">${getI18nMsg("mod_btn_export")}</button>
					<button id="hh-copy-mod" class="hh-tool-btn info">${getI18nMsg("mod_btn_copy")}</button>
				</div>
			</div>
		`);
		let wrapper = document.getElementById('hh-ui-wrapper');
		if (!wrapper) {
			wrapper = document.createElement('div');
			wrapper.id = 'hh-ui-wrapper';
			document.body.appendChild(wrapper);
		}
		wrapper.appendChild(el);
		
		const inputs = ['hh-mod-filter-type', 'hh-mod-search', 'hh-mod-time-start', 'hh-mod-time-end'];
		inputs.forEach(id => {
			el.querySelector(`#${id}`).addEventListener('input', renderModLines);
		});
		
		el.querySelector('#hh-copy-mod').onclick = () => {
			const text = getVisibleModText();
			copyToClipboard(cleanLogText(text));    
			showToast(getI18nMsg("toast_mod_copied"));
		};

		el.querySelector('#hh-export-mod').onclick = () => {
			const text = getVisibleModText();
			const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
			downloadTextFile(text, `mod-log-${ts}.txt`);
		};

		el.querySelector('#hh-mod-close').onclick = () => el.style.display = 'none';
		return el;
	}

	const getVisibleModText = () => {
		const typeFilter = document.getElementById('hh-mod-filter-type').value;
		const searchText = document.getElementById('hh-mod-search').value.toLowerCase();
		const startTime = document.getElementById('hh-mod-time-start').value;
		const endTime = document.getElementById('hh-mod-time-end').value;

		return modHistory.filter(m => {
			if (typeFilter !== 'all' && m.action !== typeFilter) return false;
			if (searchText && !m.targetName.toLowerCase().includes(searchText) && !m.targetId.includes(searchText)) return false;
			if (startTime && m.timestamp < startTime) return false;
			if (endTime && m.timestamp > endTime) return false;
			return true;
		})
		.map(m => `${getI18nMsg("mod_entry_format", [m.timestamp, m.action, m.targetName, m.targetId, m.adminName])}${m.duration ? getI18nMsg("mod_entry_duration",[m.duration.toString()]) : ''}`)
		.join('\n');
	};

	const renderModLines = () => {
		const container = document.getElementById('hh-mod-content');
		if (!container) return;

		const typeFilter = document.getElementById('hh-mod-filter-type').value;
		const searchText = document.getElementById('hh-mod-search').value.toLowerCase();
		const startTime = document.getElementById('hh-mod-time-start').value;
		const endTime = document.getElementById('hh-mod-time-end').value;

		container.innerHTML = '';
		
		const filtered = modHistory.filter(m => {
			if (typeFilter !== 'all' && m.action !== typeFilter) return false;
			if (searchText && !m.targetName.toLowerCase().includes(searchText) && !m.targetId.includes(searchText)) {
				return false;
			}
			if (startTime && m.timestamp < startTime) return false;
			if (endTime && m.timestamp > endTime) return false;
			return true;
		});

		filtered.forEach(m => {
			const line = document.createElement('div');
			line.className = 'hh-mod-line';
			line.style.borderLeft = m.action === 'BANNED' ? '3px solid #ff4444' : '3px solid #ff8800';
            line.style.display = 'block';
            
			const color = m.action === 'BANNED' ? '#ff4444' : '#ffcc00';
			line.innerHTML = DOMPurify.sanitize(`
                <span class="hh-mod-ts" style="margin-right: 6px;">[${m.timestamp}]</span>
                <span class="hh-mod-action" style="color:${color}; margin-right: 6px;">${m.action}</span>
                <span class="hh-mod-target" style="margin-right: 6px;">${m.targetName}</span>
                <span style="color:#666; margin-right: 6px;">(${m.targetId})</span>
                <span class="hh-mod-admin">by ${m.adminName}</span>
            `);
			container.appendChild(line);
		});

		document.getElementById('hh-mod-stats').innerText = `${getI18nMsg("mod_stats", [filtered.length.toString(), modHistory.length.toString()])}`;
	};
	
	const processModLog = (text) => {
		lastLogActivityTime = Date.now();
		const line = text.replace(/\u00a0/g, ' ').trim();
		if (!line) return;

		const coreMatch = line.match(/(\d{2}:\d{2}:\d{2}\.\d{3}):\s+(.*?)\s+\((?:id:\s*)?(\d+)\)\s+(kicked|banned|suspended)\s+by\s+(.*)/i);

		if (coreMatch) {
			const timestamp = coreMatch[1];
			const targetName = coreMatch[2].trim();
			const targetId = coreMatch[3];
			let action = coreMatch[4].toUpperCase();
			if (action === 'SUSPENDED') action = 'BANNED';
			
			const rawDetails = coreMatch[5].trim();
			
			let actor = rawDetails;
			let actorId = null;
			let duration = null;

			const durMatch = rawDetails.match(/(.*)\s+for\s+(\d+)\s+minutes\s*$/i);
			if (durMatch) {
				actor = durMatch[1].trim(); 
				duration = durMatch[2];
			}

			const idMatch = actor.match(/(.*?)\s+\((?:id:\s*)?(\d+)\)$/i);
			if (idMatch) {
				actor = idMatch[1].trim();
				actorId = idMatch[2];
			}

			const entry = {
				timestamp: timestamp,
				targetName: targetName,
				targetId: targetId,
				action: action,
				adminName: actor,
				adminId: actorId,
				duration: duration,
				raw: line
			};

			if (!modHistory.some(m => m.raw === line)) {
				modHistory.push(entry);
				
				if (modHistory.length > 1000) modHistory.shift();

				if (document.getElementById('hh-mod-view')) {
					renderModLines();
				}
			}
		}
	};

    function updateRegex() {
        const p = KEYWORDS.filter(k => k.enabled !== false).map(getKeywordText);
        const s = SECONDARYWORDS.filter(k => k.enabled !== false).map(getKeywordText);
        const allWords = [...p, ...s].sort((a, b) => b.length - a.length);
        const escape = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
        const wordPattern = allWords.map(escape).join('|');
        compiledRegex = new RegExp(`(\\b\\d{17}\\b|${ROLE_PATTERN}${wordPattern ? '|' + wordPattern : ''})`, "gi");
    }

let isDisconnected = false; 
let reloadInitiated = false;

const updateHeartbeat = () => {
    if (!chrome.runtime?.id) return;

	const now = Date.now();
    if (isEnabled && (now - lastLogActivityTime) > INACTIVITY_RELOAD_MS) {
        if (!reloadInitiated) {
            reloadInitiated = true;
            console.log("HH: No log activity for 5 minutes. Reloading...");
            showToast("Inactivity detected, reloading..."); 
            setTimeout(() => {
                window.top.location.reload();
            }, 2000);
        }
        return;
    }

    const isLogFrame = window.location.href.includes("StreamFile.aspx") ||
        window.location.href.includes("Proxy.ashx") ||
        document.querySelector('pre, .log-line, #ConsoleOutput');

    if (!isLogFrame) return;

    if (document.readyState === 'complete' && !isDisconnected) {
        console.log("HH: Stream finished (ReadyState Complete). Marking as disconnected.");
        isDisconnected = true;
    }

    let dot = document.getElementById('hh-heartbeat');
    if (!dot) {
        dot = document.createElement('div');
        dot.id = 'hh-heartbeat';
        dot.classList.add('pulsing');
        document.body.appendChild(dot);
    }

    if (isDisconnected) {
        dot.style.background = "#ffcc00";
        dot.style.boxShadow = "0 0 10px #ffcc00";
        dot.title = "Disconnected - Page Load Complete";
        dot.classList.remove('pulsing'); 
        
        if (!reloadInitiated) {
            reloadInitiated = true;
            console.log("HH: Connection lost. Reloading in 3 seconds...");
            setTimeout(() => {
                window.top.location.reload()
            }, 3000);
        }
    } else if (isEnabled) {
        dot.style.background = "#00ff00"; 
        dot.style.boxShadow = "0 0 5px #00ff00";
        dot.title = getI18nMsg("status_active");
        dot.classList.add('pulsing');
    } else {
        dot.style.background = "#ffcc00"; 
        dot.style.boxShadow = "0 0 5px #ffcc00";
        dot.title = getI18nMsg("status_standby");
    }
};

    const pruneOnlineState = () => {
        const now = Date.now();
        let changed = false;

        Object.values(NAME_MAP).forEach(p => {
            if (p.online && p.lastSeen && now - p.lastSeen > ONLINE_TTL) {
                p.online = false;
                changed = true;
            }
        });

        if (changed) {
            saveRegistry();
            const panel = document.getElementById('hh-player-panel');
            if (panel && typeof renderList === 'function') {
                requestAnimationFrame(() => renderList(
                    document.getElementById('hh-player-search')?.value || ""
                ));
            }
        }
    };

    const getOnlineCount = () =>
        Object.values(NAME_MAP).filter(p => p.online).length;

    const processJoinLeaveFromText = (text) => {
        const logMatch = text.match(/(joined|left).*?(\d+),?\s+(.*?)\s*\(id:\s*(\d{17})\)/i);
        if (!logMatch) return;

        const joined = logMatch[1].toLowerCase().includes('joined');
        const connId = logMatch[2];
        const name = logMatch[3].trim();
        const id = logMatch[4];

        const existing = NAME_MAP[id] || {};

        NAME_MAP[id] = {
            name: name || existing.name || getI18nMsg("name_unknown"),
            connId: connId || existing.connId,
            online: joined,
            lastSeen: joined ? Date.now() : existing.lastSeen || 0
        };

        updateRaceUI(isRacing);

    };

    const buildChatHistoryFromDOM = () => {
        const logRoot = document.querySelector('pre, #ConsoleOutput, .log-container') || document.body;
        const rawText = logRoot.innerText || logRoot.textContent;

        const entries = rawText.split(/(?=\d{2}:\d{2}:\d{2}\.\d{3}:)/);

        console.log(`HH Debug: Bootstrap processing ${entries.length} entries.`);

        entries.forEach(entry => {
            const cleaned = entry.replace(/\u00a0/g, ' ').trim();
			const lower = cleaned.toLowerCase();
            
			if (lower.includes("chat:")) {
                processChatLog(cleaned);
            }
			
			if (lower.includes("kicked") || lower.includes("banned") || lower.includes("suspended")) {
						processModLog(cleaned);
					}
        });

        console.log(`HH Debug: Bootstrap complete. Total chatHistory: ${chatHistory.length}`);
    };

    const getUIWrapper = () => {
        let wrapper = document.getElementById('hh-ui-wrapper');

        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.id = 'hh-ui-wrapper';

            Object.assign(wrapper.style, {
                position: 'fixed',
                top: '10px',
                right: '25px',
                display: 'flex',
                flexDirection: 'column', 
                alignItems: 'flex-end',
                gap: '10px',
                zIndex: '2147483647',
                pointerEvents: 'none'
            });

            document.body.appendChild(wrapper);
        }
        return wrapper;
    };

    const updateRaceUI = (active) => {
        const el = document.getElementById('hh-race-status');
        if (!el) return;
		
		if (!chrome.runtime?.id) { return; }

        const count = getOnlineCount();
        const countText = getI18nMsg("player_count", [count]);

        if (active) {
            el.innerHTML = DOMPurify.sanitize(`${getI18nMsg("race_active")}${countText}`);
            el.style.background = 'rgba(255, 0, 0, 0.2)';
            el.style.color = '#ff4d4d';
            el.style.border = '1px solid #ff4d4d';
        } else {
            el.innerHTML = DOMPurify.sanitize(`${getI18nMsg("race_none")}${countText}`);
            el.style.background = 'rgba(255, 255, 255, 0.1)';
            el.style.color = '#ccc';
            el.style.border = '1px solid #444';
        }
    };

// --- UI: TOOLBAR (Runs in Log Frame) ---
    const createToolbar = () => {
        const isLogFrame = window.location.href.includes("StreamFile.aspx") ||
            window.location.href.includes("Proxy.ashx") ||
            document.querySelector('pre, .log-line, #ConsoleOutput');
        if (!isLogFrame) return;
        if (document.getElementById('hh-toolbar')) return;

        const wrapper = getUIWrapper();

        if (!document.body || !wrapper) {
            console.log("Failing to create toolbar trying again in 500");
            setTimeout(createToolbar, 500);
            return;
        }

        const toolbar = document.createElement('div');
        toolbar.id = 'hh-toolbar';
		toolbar.style.pointerEvents = 'auto';
		
        const tools = [
            {label: getI18nMsg("tool_sid_label"), type: 'info', icon: '🛠️', id: 'hh-sid-trigger', desc: getI18nMsg("tool_sid_desc")},
            {label: getI18nMsg("tool_chat_label"), type: 'info', icon: '💬', action: 'openChat', desc: getI18nMsg("tool_chat_desc")},
			{label: getI18nMsg("tool_mod_label"), type: 'info', icon: '🛡️', action: 'openModLog', desc: getI18nMsg("tool_mod_desc")},
            {label: getI18nMsg("tool_msg_label"), type: 'info', icon: '💬', id: 'hh-msg-trigger', desc: getI18nMsg("tool_msg_desc")},
            {label: getI18nMsg("tool_players_label"), type: 'info', icon: '📋', action: 'togglePlayers', desc: getI18nMsg("tool_players_desc")},
            {label: getI18nMsg("tool_commands_label"), type: 'info', icon: '🖥️', id: 'hh-cmd-trigger', desc: getI18nMsg("tool_commands_desc")},
			{label: getI18nMsg("tool_restart_label"), type: 'danger', icon: '🔄', cmd: 'restart', desc: getI18nMsg("tool_restart_desc")}
        ];

        tools.forEach(tool => {
            const btn = document.createElement('div');
            btn.className = `hh-tool-btn ${tool.type}`;
            btn.innerHTML = DOMPurify.sanitize(`<span>${tool.icon}</span> ${tool.label}`);
            btn.title = tool.desc;

			if (tool.id) btn.id = tool.id;

            btn.onclick = (e) => {
                if (tool.id === 'hh-sid-trigger') {
                    e.stopPropagation();
                    const menu = document.getElementById('hh-toolbar-sid-submenu');
                    document.getElementById('hh-toolbar-msg-submenu').style.display = 'none';
                    document.getElementById('hh-toolbar-cmd-submenu').style.display = 'none';
                    menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
                } else if (tool.id === 'hh-cmd-trigger') {
					e.stopPropagation();
                    const menu = document.getElementById('hh-toolbar-cmd-submenu');
                    document.getElementById('hh-toolbar-msg-submenu').style.display = 'none';
                    document.getElementById('hh-toolbar-sid-submenu').style.display = 'none';
                    menu.style.display = menu.style.display === 'block' ? 'none' : 'block'					
                } else if (tool.id === 'hh-msg-trigger') {
                    e.stopPropagation();
                    const menu = document.getElementById('hh-toolbar-msg-submenu');
                    document.getElementById('hh-toolbar-sid-submenu').style.display = 'none';
                    document.getElementById('hh-toolbar-cmd-submenu').style.display = 'none';
                    menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
                } else if (tool.action === 'togglePlayers') {
                    togglePlayerList();
                } else if (tool.cmd === 'restart') {
                    if (!restartClickTimer) {
                        restartClickTimer = setTimeout(() => {
                            restartClickTimer = null;
                            showToast(getI18nMsg("toast_restart_confirm"));
                        }, 500); 
                    } else {
                        clearTimeout(restartClickTimer);
                        restartClickTimer = null;
                        safeSendMessage({action: "PROXY_COMMAND", cmd: "restart"});
                        showToast(getI18nMsg("toast_restarting"));
                    }
                } else if (tool.action === 'openChat') {
                    openChatSelector();
                } else if (tool.action === 'perma') {
                    sid = prompt(getI18nMsg("prompt_steam_id_to_ban"));
                    if (!sid || isNaN(sid)) return;
					handleBanAction(sid, PERMA_DUR);
                } else if (tool.action === 'openModLog') {
					const view = document.getElementById('hh-mod-view') || createModView();
					renderModLines();
					view.style.display = 'flex';
				} else {
                    safeSendMessage({action: "PROXY_COMMAND", cmd: tool.cmd});
                    showToast(getI18nMsg("toast_sent", [tool.label]));
                }
            };
            toolbar.appendChild(btn);

        });

        const infoGroup = document.createElement('div');
        infoGroup.className = 'hh-info-group';
        infoGroup.innerHTML = DOMPurify.sanitize(`
			<div id="hh-race-status" class="hh-status-tag" title="${getI18nMsg("race_title")}">${getI18nMsg("race_none")}</div>
			<div id="hh-track-name" class="hh-track-display" title="${getI18nMsg("race_track_title")}">${getI18nMsg("waiting_for_track")}</div>
		  `);

		updateRaceUI(isRacing);
        toolbar.appendChild(infoGroup);

        const audioStatusEl = document.createElement('div');
        audioStatusEl.id = 'hh-audio-status';
        audioStatusEl.className = 'hh-status-tag';
        Object.assign(audioStatusEl.style, {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            padding: '6px 10px',
            borderRadius: '6px',
            fontSize: '11px',
            fontWeight: '600',
            whiteSpace: 'nowrap',
            alignSelf: 'center'
        });
        audioStatusEl.onclick = async (e) => {
            e.stopPropagation();
            await primeAudio();
            if (!isMuted && audioCtx && audioCtx.state === 'running') {
                lastDingTime = 0;
                playDing();
            }
        };

        updateAudioUI();
        toolbar.appendChild(audioStatusEl);
		

		const msgSubmenu = document.createElement('div');
        msgSubmenu.id = 'hh-toolbar-msg-submenu';
        msgSubmenu.className = 'hh-action-menu';
        msgSubmenu.style.display = 'none';
        msgSubmenu.style.top = '100%';
        msgSubmenu.style.left = '0';
        msgSubmenu.style.marginTop = '5px'; 
        msgSubmenu.style.minWidth = '150px';

		const msgBtn = toolbar.querySelector('#hh-msg-trigger');
        if (msgBtn) {
            msgBtn.style.position = 'relative'; 
            msgBtn.appendChild(msgSubmenu);
        } else {
            toolbar.appendChild(msgSubmenu); 
        }

        const cmdSubmenu = document.createElement('div');
		cmdSubmenu.id = 'hh-toolbar-cmd-submenu';
        cmdSubmenu.className = 'hh-action-menu';
		Object.assign(cmdSubmenu.style, {
			display: 'none',
			top: '100%',
			left: '0',
			marginTop: '5px',
			minWidth: '150px',
		});

		const cmdBtn = toolbar.querySelector('#hh-cmd-trigger');
        if (cmdBtn) {
            cmdBtn.style.position = 'relative'; 
            cmdBtn.appendChild(cmdSubmenu);
        } else {
            toolbar.appendChild(cmdSubmenu); 
        }

        const cmdActions = [
            {label: getI18nMsg("tool_users_label"), type: 'users', icon: '👥', cmd: 'users', desc: getI18nMsg("tool_users_desc")},
            {label: getI18nMsg("tool_list_label"), type: 'list', icon: '🗒️', cmd: 'el list', desc: getI18nMsg("tool_list_desc")},
            {label: getI18nMsg("tool_select_label"), type: 'select', icon: '✅', cmd: 'el select', desc: getI18nMsg("tool_select_desc")},
	        {label: getI18nMsg("tool_help_label"), type: 'info', icon: '❓', action: 'openHelp', desc: getI18nMsg("tool_help_desc")},
			{label: '', type: 'matrix', icon: '🕶️', desc: getI18nMsg("tool_spluts_desc")}
        ];
				
	    cmdActions.forEach(act => {
            const item = document.createElement('div');
            item.className = 'hh-menu-item';
            item.innerHTML = DOMPurify.sanitize(`<span>${act.icon}</span> ${act.label}`);
			item.title = act.desc;
            item.onclick = (e) => {
                e.stopPropagation();
				if(act.type === 'select') {
					const num = prompt(`${getI18nMsg("prompt_num")}`);
					if (!num || isNaN(num)) return;
					const finalCmd = `${act.cmd} ${num}`;
					safeSendMessage({action: "PROXY_COMMAND", cmd: finalCmd, autoSubmit: true});
				} else if (act.action === 'openHelp') {
					openHelpWindow();
				} else if (act.type === 'matrix') {
					enterTheMatrix();
				} else {
					safeSendMessage({action: "PROXY_COMMAND", cmd: act.cmd, autoSubmit: true});
				}
                   
                cmdSubmenu.style.display = 'none';
            };
            cmdSubmenu.appendChild(item);
        });
		
        const sidSubmenu = document.createElement('div');
        sidSubmenu.id = 'hh-toolbar-sid-submenu';
        sidSubmenu.className = 'hh-action-menu';
        sidSubmenu.style.display = 'none';
        sidSubmenu.style.top = '100%';
        sidSubmenu.style.bottom = 'auto';
        
        sidSubmenu.innerHTML = DOMPurify.sanitize(`
            <div class="hh-menu-row" data-type="prompt_ban" data-dur="${PERMA_DUR}">${getI18nMsg("submenu_permanent_ban")}</div>
            <div class="hh-menu-row" data-type="prompt_unban">${getI18nMsg("menu_unban") || 'Local Unban'}</div>
            <div class="hh-menu-row" data-type="parent">${getI18nMsg("menu_role")}
                <div class="hh-submenu">
                    <div class="hh-submenu-item" data-type="prompt_role" data-role="default">${getI18nMsg("submenu_set_default")}</div>
                    <div class="hh-submenu-item" data-type="prompt_role" data-role="vip">${getI18nMsg("submenu_set_vip")}</div>
                    <div class="hh-submenu-item" data-type="prompt_role" data-role="moderator">${getI18nMsg("submenu_set_moderator")}</div>
                    <div class="hh-submenu-item" data-type="prompt_role" data-role="admin">${getI18nMsg("submenu_set_admin")}</div>
                </div>
            </div>
            <div class="hh-menu-row" data-type="parent">${getI18nMsg("global_actions") || 'Global Actions'}
                <div class="hh-submenu">
                    <div class="hh-submenu-item" data-type="prompt_global_ban" data-dur="${PERMA_DUR}">${getI18nMsg("global_ban") || 'Global Ban'}</div>
                    <div class="hh-submenu-item" data-type="prompt_global_unban">${getI18nMsg("global_unban") || 'Global Unban'}</div>
                    <div class="hh-submenu-item" data-type="prompt_global_role" data-role="default">${getI18nMsg("submenu_set_default")}</div>
                    <div class="hh-submenu-item" data-type="prompt_global_role" data-role="vip">${getI18nMsg("submenu_set_vip")}</div>
                    <div class="hh-submenu-item" data-type="prompt_global_role" data-role="moderator">${getI18nMsg("submenu_set_moderator")}</div>
                    <div class="hh-submenu-item" data-type="prompt_global_role" data-role="admin">${getI18nMsg("submenu_set_admin")}</div>
                </div>
            </div>
        `);

		sidSubmenu.onclick = (e) => {
            const item = e.target.closest('.hh-menu-row, .hh-submenu-item');
            if (!item || item.getAttribute('data-type') === 'parent') return;

            e.stopPropagation();
            const type = item.getAttribute('data-type');
            const role = item.getAttribute('data-role');
            const dur = item.getAttribute('data-dur');
            const label = item.textContent.replace('Global Role: ', '');

            const sid = prompt(`${getI18nMsg("prompt_steam_id", [label]) || 'Enter SteamID for: ' + label}`);
            if (!sid || isNaN(sid) || sid.length !== 17) return;

            if (type === 'prompt_global_ban') {
                const cmd = `ban ${sid}`;
                handleModAction('ban', sid, { duration: dur, name: getI18nMsg("queue_manual_entry"), global: true });
                safeSendMessage({ action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId() });
                showToast("Global ban initiated via tab queue");
            } else if (type === 'prompt_global_unban') {
                const cmd = `unban ${sid}`;
                safeSendMessage({ action: "PROXY_COMMAND", cmd: cmd, autoSubmit: true });
                safeSendMessage({ action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId() });
                showToast("Global unban initiated via tab queue");
            } else if (type === 'prompt_global_role') {
                const cmd = `role ${sid},${role}`;
                safeSendMessage({ action: "PROXY_COMMAND", cmd: cmd, autoSubmit: true });
                safeSendMessage({ action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId() });
                showToast(`Global role (${role}) initiated via tab queue`);
            } else if (type === 'prompt_ban') {
                handleModAction('ban', sid, { duration: dur, name: getI18nMsg("queue_manual_entry") });
            } else if (type === 'prompt_unban') {
                safeSendMessage({ action: "PROXY_COMMAND", cmd: `unban ${sid}`, autoSubmit: true });
                showToast("Local unban sent");
            } else if (type === 'prompt_role') {
                handleModAction('role', sid, { role: role, name: getI18nMsg("queue_manual_entry") });
            }

            sidSubmenu.style.display = 'none';
        };

        toolbar.appendChild(sidSubmenu); 

        wrapper.prepend(toolbar);

        document.addEventListener('click', () => {
            msgSubmenu.style.display = 'none';
            sidSubmenu.style.display = 'none';
            cmdSubmenu.style.display = 'none';
        });

        updateToolbarMessages(MESSAGES, msgSubmenu);
    };

    const openChatSelector = () => {
        const chatView = document.getElementById('hh-chat-view') || createChatView();

        injectChatPlayerDropdown(chatView);

        if (!window.currentViewedId) {
            const firstOnline = Object.entries(NAME_MAP)
                .find(([_, v]) => v.online);

            if (firstOnline) {
                openPlayerChat(firstOnline[0], firstOnline[1].name);
                chatView.querySelector('.hh-chat-player-select').value = firstOnline[0];
            }
        }

        chatView.style.display = 'flex';
    };

    const injectChatPlayerDropdown = (chatView) => {
        if (chatView.querySelector('.hh-chat-player-select')) return;

        const headerLeft = chatView.querySelector('.hh-header-left');

        const select = document.createElement('select');
        select.className = 'hh-chat-player-select';
        const filter = document.createElement('input');
        filter.type = 'text';
        filter.placeholder = getI18nMsg("filter_users");
        filter.className = 'hh-chat-player-filter';

        const rebuildOptions = () => {
            const term = filter.value.toLowerCase().trim();
            select.innerHTML = '';

            const allOpt = document.createElement('option');
            allOpt.value = "ALL";
            allOpt.textContent = getI18nMsg("all_players_option");
            select.appendChild(allOpt);

            const sorted = Object.entries(NAME_MAP)
                .filter(([, data]) =>
                    !term || (data.name || '').toLowerCase().includes(term)
                )
                .sort(([, a], [, b]) => {
                    if (a.online !== b.online) return a.online ? -1 : 1;
                    return (a.name || '').localeCompare(b.name || '');
                });

            sorted.forEach(([sid, data]) => {
                const opt = document.createElement('option');
                opt.value = sid;
                opt.textContent = `${data.online ? '🟢' : '⚫'} ${data.name}`;
                select.appendChild(opt);
            });

            if (window.currentViewedId && select.querySelector(`option[value="${window.currentViewedId}"]`)) {
                select.value = window.currentViewedId;
            } else {
                select.value = "ALL";
                window.currentViewedId = "ALL";
            }

            renderChatLines();
            const content = chatView.querySelector('.hh-chat-content');
            if (content) content.scrollTop = 0;
        };

        rebuildOptions();

        select.onchange = () => {
            window.currentViewedId = select.value;
            const title = chatView.querySelector('.hh-panel-title');

            if (select.value === 'ALL') {
                title.innerText = `${getI18nMsg("chat_history_title")}`;
            } else {
                const data = NAME_MAP[select.value];
                if (data) title.innerText = `${getI18nMsg("chat_username", [data.name])}`;
            }
            renderChatLines();
        };

        filter.oninput = () => rebuildOptions();
        headerLeft.prepend(filter);
        headerLeft.prepend(select);
    };

    const togglePlayerList = () => {
        let panel = document.getElementById('hh-player-panel');
        if (panel) {
            panel.remove();
            renderList = null;
            return;
        }

        panel = document.createElement('div');
        panel.id = 'hh-player-panel';
        panel.style.pointerEvents = 'auto';
        panel.innerHTML = DOMPurify.sanitize(`
    <div class="hh-panel-header">
      <span>${getI18nMsg("online_players")}</span>
      <input type="text" id="hh-player-search" placeholder="${getI18nMsg("search_placeholder")}">
      <button id="hh-panel-close">×</button>
    </div>
    <div id="hh-player-list-content"></div>
  `);

        getUIWrapper().appendChild(panel);

        renderList = (filter = "") => {
            const content = document.getElementById('hh-player-list-content');

            if (!content) {
                renderList = null;
                return;
            }

            content.innerHTML = "";

            Object.keys(NAME_MAP)
                .filter(id => NAME_MAP[id].online === true)
                .sort((a, b) => (NAME_MAP[a].name || "").localeCompare(NAME_MAP[b].name || ""))
                .forEach(id => {
                    const data = NAME_MAP[id];
                    if (data.name.toLowerCase().includes(filter.toLowerCase())) {
                        const row = document.createElement('div');
                        row.className = 'hh-player-row';

						const infoDiv = document.createElement('div');
						infoDiv.className = 'hh-player-info';
						infoDiv.title = getI18nMsg("player_list_copy_title");

						const nameSpan = document.createElement('span');
						nameSpan.className = 'hh-player-name';
						nameSpan.textContent = data.name;

						const idSpan = document.createElement('span');
						idSpan.className = 'hh-player-id';
						idSpan.textContent = id;

						infoDiv.append(nameSpan, idSpan);

						const actionsDiv = document.createElement('div');
						actionsDiv.className = 'hh-player-actions';

						const btnProfile = document.createElement('button');
						btnProfile.className = 'hh-btn-profile';
						btnProfile.title = getI18nMsg("player_list_profile_title");
						btnProfile.textContent = 'P';

						const btnKick = document.createElement('button');
						btnKick.className = 'hh-btn-kick';
						btnKick.title = getI18nMsg("player_list_kick_title");
						btnKick.textContent = 'K';

						const btnBan = document.createElement('button');
						btnBan.className = 'hh-btn-ban';
						btnBan.title = getI18nMsg("player_list_ban_title");
						btnBan.textContent = 'B';

						actionsDiv.append(btnProfile, btnKick, btnBan);
						row.append(infoDiv, actionsDiv);

                        row.querySelector('.hh-player-info').onclick = () => {
                            navigator.clipboard.writeText(id);
                            showToast(getI18nMsg("toast_copied_id",[id]));
                        };

                        row.querySelector('.hh-btn-profile').onclick = (e) => {
                            e.stopPropagation();
                            safeSendMessage({action: "OPEN_TAB", url: `https://steamcommunity.com/profiles/${id}`});
                        };

                        row.querySelector('.hh-btn-kick').onclick = (e) => {
                            e.stopPropagation();
                            safeSendMessage({action: "PROXY_COMMAND", cmd: `kick ${data.connId}`});
                        };

                        row.querySelector('.hh-btn-ban').onclick = (e) => {
                            e.stopPropagation();
							handleModAction('ban', id, PERMA_DUR);
                        };

						row.oncontextmenu = (e) => {
							if (!isEnabled) return;
							
							e.preventDefault();
							e.stopPropagation();
							showPlayerContextMenu(e, { name: data.name, id: id });
						};

                        content.appendChild(row);
                    }
                });
        };

        document.getElementById('hh-player-search').oninput = (e) => renderList(e.target.value);
        document.getElementById('hh-panel-close').onclick = () => {
            panel.remove();
            renderList = null;
        };

        renderList();
    };

    const openPlayerChat = (steamId, name) => {
        const chatView = document.getElementById('hh-chat-view') || createChatView();
        const title = chatView.querySelector('.hh-panel-title');
        const searchInput = chatView.querySelector('.hh-chat-search');
        const select = chatView.querySelector('.hh-chat-player-select');

        window.currentViewedId = steamId;

        title.innerText = `${getI18nMsg("chat_username", [name])}`;
        if (searchInput) searchInput.value = ''; 

        if (select) {
            select.value = steamId;
        }

        renderChatLines(); 
        chatView.style.display = 'flex';
    };

    const renderChatLines = () => {
        const chatView = document.getElementById('hh-chat-view');
        if (!chatView) return;

        const content = chatView.querySelector('.hh-chat-content');
        if (!content) return;

        content.textContent = '';

        const select = chatView.querySelector('.hh-chat-player-select');
        const sid = select ? select.value : (window.currentViewedId || 'ALL');

        const searchInput = chatView.querySelector('.hh-chat-search');
        const term = searchInput ? searchInput.value.toLowerCase().trim() : '';

        const startTime = chatView.querySelector('#hh-chat-start')?.value.trim();
        const endTime = chatView.querySelector('#hh-chat-end')?.value.trim();
        const hideServer = chatView.querySelector('#hh-hide-server')?.checked;

        chatHistory
            .filter(m => {
                if (sid !== 'ALL' && m.steamId !== sid) return false;
                if (hideServer && m.steamId === "0") return false;
                if (term && (!m.message || !m.message.toLowerCase().includes(term))) return false;
                if (startTime) {
                    if (m.timestamp === "History") return false; 
                    if (m.timestamp < startTime) return false;
                }
                if (endTime) {
                    if (m.timestamp !== "History" && m.timestamp > endTime) return false;
                }
                return true;
            })
            .forEach(m => {
                content.appendChild(buildChatLine(m));
            });
    };

    const getVisibleChatText = () => {
        const chatView = document.getElementById('hh-chat-view');
        if (!chatView) return '';

        const select = chatView.querySelector('.hh-chat-player-select');
        const sid = select ? select.value : (window.currentViewedId || 'ALL');

        const searchInput = chatView.querySelector('.hh-chat-search');
        const term = searchInput ? searchInput.value.toLowerCase().trim() : '';

        const startTime = chatView.querySelector('#hh-chat-start')?.value.trim();
        const endTime = chatView.querySelector('#hh-chat-end')?.value.trim();
        const hideServer = chatView.querySelector('#hh-hide-server')?.checked;

        return chatHistory
            .filter(m => {
                if (sid !== 'ALL' && m.steamId !== sid) return false;
                if (hideServer && m.steamId === "0") return false;
                if (term && (!m.message || !m.message.toLowerCase().includes(term))) return false;

                if (startTime) {
                    if (m.timestamp === "History") return false;
                    if (m.timestamp < startTime) return false;
                }
                if (endTime) {
                    if (m.timestamp !== "History" && m.timestamp > endTime) return false;
                }
                return true;
            })
            .map(m => `[${m.timestamp}] ${m.name}: ${m.message}`)
            .join('\n');
    };


    const downloadTextFile = (text, filename) => {
        const blob = new Blob([text], {type: 'text/plain;charset=utf-8;'});
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();

        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    function createChatView() {
        const el = document.createElement('div');
        el.id = 'hh-chat-view';
		el.style.resize = 'both';
		el.style.overflow = 'auto';
		el.style.minWidth = '300px';
		el.style.minHeight = '200px';
		el.style.pointerEvents = 'auto'
        el.innerHTML = DOMPurify.sanitize(`
        <div class="hh-panel-header">
            <div class="hh-header-left">
                <span class="hh-panel-title">${getI18nMsg("chat_history")}</span>
            </div>
            <div style="display:flex; align-items:center;">
                <input type="text" class="hh-chat-search" placeholder="${getI18nMsg("search_keywords_placeholder")}">
                <span id="hh-chat-close" style="cursor:pointer;color:#ff4444;font-weight:bold;">✖</span>
            </div>
        </div>
        
        <div class="hh-chat-filter-row">
            <input type="text" id="hh-chat-start" class="hh-chat-time-input" placeholder="${getI18nMsg("time_start_placeholder")}">
            <input type="text" id="hh-chat-end" class="hh-chat-time-input" placeholder="${getI18nMsg("time_end_placeholder")}">
            
            <label class="hh-chat-checkbox-label" title="${getI18nMsg("search_hide_title")}">
                <input type="checkbox" id="hh-hide-server" checked> 
                ${getI18nMsg("search_hide_server")}
            </label>
        </div>
        
        <div class="hh-chat-content"></div>
        <div class="hh-chat-footer">
            <button id="hh-export-chat" class="hh-tool-btn info">${getI18nMsg("popup_btn_export")}</button>
            <button id="hh-copy-chat" class="hh-tool-btn info">${getI18nMsg("mod_btn_copy")}</button>
        </div>
    `);

        el.querySelector('.hh-chat-search').oninput = renderChatLines;
        el.querySelector('#hh-chat-start').oninput = renderChatLines;
        el.querySelector('#hh-chat-end').oninput = renderChatLines;
        el.querySelector('#hh-hide-server').onchange = renderChatLines;

        el.querySelector('#hh-copy-chat').onclick = () => {
            const text = getVisibleChatText();
            copyToClipboard(text);			
            showToast(getI18nMsg("toast_mod_copied"));
        };

        el.querySelector('#hh-export-chat').onclick = () => {
            const text = getVisibleChatText();
            if (!text) {
				showToast(getI18nMsg("toast_mod_no_content"));
                return;
            }

            const sid = window.currentViewedId || "ALL";
			const name = (NAME_MAP[sid]?.name || getI18nMsg("global_chat")).replace(/[^\w\d_-]+/g, '_');
            const ts = new Date().toISOString().replace(/[:T]/g, '-').split('.')[0];
            const filename = `chat_${name}_${ts}.txt`;

            downloadTextFile(text, filename);
            showToast(getI18nMsg("toast_exported",[filename]));
        };
		let wrapper = document.getElementById('hh-ui-wrapper');
		if (!wrapper) {
			wrapper = document.createElement('div');
			wrapper.id = 'hh-ui-wrapper';
			document.body.appendChild(wrapper);
		}
		wrapper.appendChild(el);
        el.querySelector('#hh-chat-close').onclick = () => {
            el.remove();
            window.currentViewedId = null;
        };
        return el;
    }

    const updateToolbarMessages = (messages, container) => {
        if (!container) container = document.getElementById('hh-toolbar-msg-submenu');
        if (!container) return;

        container.innerHTML = '';

        const globalMessages = messages.filter(m => !m.text.includes('{player}'));

        if (globalMessages.length === 0) {
            container.innerHTML = DOMPurify.sanitize(`<div class="hh-menu-item disabled">${getI18nMsg("messages_global_empty")}</div>`);
            return;
        }

        globalMessages.forEach(msg => {
            const item = document.createElement('div');
            item.className = 'hh-menu-item';
            item.textContent = msg.label || msg.text.substring(0, 20);
            item.title = msg.text;

            item.onclick = (e) => {
                e.stopPropagation();

                safeSendMessage({action: "PROXY_COMMAND", cmd: `message ${msg.text}`});

                showToast(getI18nMsg("toast_signal",[msg.label]));
                container.style.display = 'none';
            };

            container.appendChild(item);
        });
    };

    // --- UI: QUEUE DISPLAY ---
    const updateQueueDisplay = () => {
        const isLogArea = window.location.href.includes("StreamFile") ||
            window.location.href.includes("Proxy.ashx") ||
            document.getElementById('ConsoleOutput');

        if (!isLogArea) return;

        const wrapper = getUIWrapper();
        if (!wrapper) return;

        let container = document.getElementById('hh-queue-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'hh-queue-container';
			container.style.pointerEvents = 'auto';
            container.innerHTML = DOMPurify.sanitize(`
        <div id="hh-queue-header"><span>${getI18nMsg("queue_title")}</span><span id="hh-queue-count">0</span></div>
        <div id="hh-queue-list"></div>
      `);
            wrapper.appendChild(container);
        }

        if (banQueue.length === 0) {
            container.style.display = 'none';
            return;
        }

        container.style.display = 'flex';
        const countEl = container.querySelector('#hh-queue-count');
        const listEl = container.querySelector('#hh-queue-list');

        if (countEl) countEl.textContent = `${banQueue.length}`;
        if (listEl) {
            listEl.innerHTML = '';
            banQueue.forEach((item, index) => {
                const row = document.createElement('div');
                row.className = 'hh-queue-row';

                let extraLabel = "";
                if (item.type === 'role') {
                    extraLabel = `<span style="margin-left:8px; color:#00ffff; font-weight:bold;">[Role: ${item.role || getI18nMsg("queue_role_check")}]</span>`;
                } else {
                    const d = (item.dur === PERMA_DUR) ? "Perma" : `${item.dur}m`;
                    extraLabel = `<span style="margin-left:8px; color:#ffbc00; font-weight:bold;">[${getI18nMsg("menu_ban_prefix")} ${d}]</span>`;
                }

                row.innerHTML = DOMPurify.sanitize(`
          <div class="hh-queue-info">
            <span class="hh-queue-name" style="display:block; font-size:0.9em; opacity:0.8;">${item.name}</span>
            <span class="hh-queue-sid" style="display:flex; align-items:center;">${item.sid} ${extraLabel}</span>
          </div>
          <span class="hh-queue-remove">&times;</span>
        `);

                row.querySelector('.hh-queue-remove').onclick = () => {
                    banQueue.splice(index, 1);
                    updateQueueDisplay();
                };
                listEl.appendChild(row);
            });
        }

        if (!document.getElementById('hh-queue-container')) wrapper.appendChild(container);
    };

    const safeSendMessage = (msg) => {
        try {
            if (chrome?.runtime?.id) {
                chrome.runtime.sendMessage(msg);
            }
        } catch (e) {
            // Extension context invalidated — safe to ignore
        }
    };

    // --- CORE LOGIC ---
    const checkRaceStatus = (text, isSilent = false) => {
        if (/Loading\s+Level:/i.test(text)) {
            const trackMatch = text.match(/Loading\s+level:\s*([^(\n]+)/i);
            if (trackMatch && trackMatch[1]) {
                const trackName = trackMatch[1].trim();
                const trackEl = document.getElementById('hh-track-name');
                if (trackEl) trackEl.textContent = trackName;
            }
        }

        if (/race\s+started/i.test(text)) {
            if (!isRacing) {
                isRacing = true;
                safeSendMessage({action: "SET_RACE_MODE", value: true});
                if (isSilent) showToast(getI18nMsg("toast_queued_bans"));
                updateRaceUI(true);
            }
        } else if (/race\s+finished/i.test(text) || /race\s+abandoned/i.test(text)) {
            if (isRacing) {
                isRacing = false;
                safeSendMessage({action: "SET_RACE_MODE", value: false});
                if (isSilent) showToast(getI18nMsg("toast_bans_not_queued"));
                processBanQueue();
                updateRaceUI(false);
            }
        }
    };

    const processChatLog = (text) => {
        const line = text.replace(/\u00a0/g, ' ').trim();
        if (!line || line.length < 10) return;

        if (seenChatLines.has(line)) return;
        seenChatLines.add(line);

        const chatMatch = line.match(/(?:(\d{2}:\d{2}:\d{2}\.\d{3}):\s*)?Chat:\s*(.*?)\s*\(id:\s*(\d+)\):\s*(.*)/i);

        if (chatMatch) {
            const timestamp = chatMatch[1] || "History";
            const name = chatMatch[2].trim();
            const steamId = chatMatch[3].trim();
            const message = chatMatch[4].trim();

            if (timestamp === "History") {
                const isDuplicate = chatHistory.some(h =>
                    h.name === name && h.message === message && h.steamId === steamId
                );
                if (isDuplicate) return;
            }

            chatHistory.push({timestamp, name, steamId, message});

            if (chatHistory.length > 5000) chatHistory.shift();
            if (window.currentViewedId === steamId) renderChatLines();
        }
    };

    const playDing = () => {
		if (!isEnabled || isMuted) return;
        if (!ensureAudioReady()) return;

        const now = Date.now();
        if (now - lastDingTime < DING_COOLDOWN) return;
        lastDingTime = now;

        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, audioCtx.currentTime);

        gain.gain.setValueAtTime(0, audioCtx.currentTime);
        gain.gain.linearRampToValueAtTime(0.1, audioCtx.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);

        osc.connect(gain);
        gain.connect(audioCtx.destination);

        osc.start();
        osc.stop(audioCtx.currentTime + 0.5);
    };

    const playAlarm = () => {
		if (!isEnabled || isMuted) return;
        if (!ensureAudioReady()) return;

        const now = Date.now();
        if (now - lastAlarmTime < DING_COOLDOWN) return;
        lastAlarmTime = now;
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();

        osc1.frequency.setValueAtTime(440, audioCtx.currentTime);
        osc2.frequency.setValueAtTime(445, audioCtx.currentTime);

        osc1.type = 'sawtooth';
        osc2.type = 'sawtooth';

        const gain = audioCtx.createGain();
        gain.gain.setValueAtTime(0.1, audioCtx.currentTime);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(audioCtx.destination);

        osc1.start();
        osc2.start();
        osc1.stop(audioCtx.currentTime + 0.3);
        osc2.stop(audioCtx.currentTime + 0.3);
    };


    const scanForKeywords = (text) => {
        const normalize = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const normMsg = normalize(text);

        const dingKeywords = KEYWORDS.filter(k => k.enabled !== false && k.ding === true);
        const dingSecondWords = SECONDARYWORDS.filter(k2 => k2.enabled !== false && k2.ding === true);

        if (dingKeywords.some(k => normMsg.includes(normalize(getKeywordText(k))))) {
            playAlarm();
        }

        if (dingSecondWords.some(k2 => normMsg.includes(normalize(getKeywordText(k2))))) {
            playDing();
        }
    };

    const processBanQueue = () => {
        if (banQueue.length === 0) return;
        safeSendMessage({action: "SET_QUEUE_MODE", value: true});
        let combinedLogs = [];
		queuedBansMsgs = [];

        banQueue.forEach((item, index) => {
            setTimeout(() => {
                let cmd;
                if (item.type === 'role') {
                    cmd = `role ${item.sid}`;
                    if (item.role) cmd += `,${item.role}`;
                    combinedLogs.push(`${item.name} (${item.sid}) role set to ${item.role || 'Check'} by Server`);
                } else {
                    cmd = (item.dur === PERMA_DUR) ? `ban ${item.sid}` : `ban ${item.sid},${item.dur}`;
					const msg = `${item.name} (${item.sid}) suspended by Server for ${item.dur} minutes`
                    combinedLogs.push(msg);
					queuedBansMsgs.push(msg);
                }

                safeSendMessage({action: "PROXY_COMMAND", cmd: cmd, autoSubmit: true});

                if (index === banQueue.length - 1) {
                    setTimeout(() => {
                        safeSendMessage({action: "SET_QUEUE_MODE", value: false});
                    }, 1000);
                }
            }, index * 2000);
        });

        copyToClipboard(queuedBansMsgs.join("\n"));
        showToast( getI18nMsg("toast_processing",[banQueue.length]));
        banQueue = [];
        updateQueueDisplay();
    };

    const showToast = (msg) => {
        if (document.body.classList.contains('hh-disabled')) return;

        if (!isEnabled) return;

        const toast = document.createElement('div');
        toast.className = 'hh-toast';
        toast.textContent = msg;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 3000);
    };

    const loadRegistry = () => {
        try {
            const saved = sessionStorage.getItem('hh_registry');
            if (saved) NAME_MAP = JSON.parse(saved);
        } catch (e) {
            NAME_MAP = {};
        }
    };
    const saveRegistry = () => sessionStorage.setItem('hh_registry', JSON.stringify(NAME_MAP));

	const copyToClipboard = (text) => {
		const cleanText = text
        .replace(/[\u00a0\u1680​\u180e\u2000-\u200a\u202f\u205f\u3000]/g, " ")
        .replace(/[ \t]+/g, " ")
        .trim();
		
		if (navigator.clipboard && navigator.clipboard.writeText) {
			navigator.clipboard.writeText(cleanText).catch(err => {
				console.error('Failed to copy: ', err);
			});
		} else {
			const textArea = document.createElement("textarea");
			textArea.value = cleanText;
			document.body.appendChild(textArea);
			textArea.select();
			try {
				document.execCommand('copy');
			} catch (err) {
				console.error('Fallback copy failed: ', err);
			}
			document.body.removeChild(textArea);
		}
    };

    const injectToInput = (cmd, autoSubmit = false) => {
        const input = document.getElementById("ContentPlaceHolderMain_ServiceWebConsoleInput1_TextBoxCommand") ||
            document.querySelector('input[id*="TextBoxCommand"]');

        if (!input) return;

        input.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        if (nativeSetter) nativeSetter.call(input, cmd);
        else input.value = cmd;

        input.dispatchEvent(new Event('input', {bubbles: true}));
        input.dispatchEvent(new Event('change', {bubbles: true}));

        if (autoSubmit) {
            setTimeout(() => {
                input.dispatchEvent(new KeyboardEvent('keydown', {
                    bubbles: true,
                    cancelable: true,
                    keyCode: 13,
                    which: 13,
                    key: 'Enter'
                }));
                input.dispatchEvent(new KeyboardEvent('keypress', {
                    bubbles: true,
                    cancelable: true,
                    keyCode: 13,
                    which: 13,
                    key: 'Enter'
                }));
                input.dispatchEvent(new KeyboardEvent('keyup', {
                    bubbles: true,
                    cancelable: true,
                    keyCode: 13,
                    which: 13,
                    key: 'Enter'
                }));
                input.blur();
            }, 100);
        }
    };

    const stripHighlights = () => {
        document.querySelectorAll('.hh-highlight, .hh-secondaryhighlight, .hh-idhighlight').forEach(el => {
            const parent = el.parentNode;
            if (parent) {
                while (el.firstChild) parent.insertBefore(el.firstChild, el);
                parent.removeChild(el);
            }
        });
    };

    const applyStyles = (sync) => {
        if (!document.body) return;
        const root = document.documentElement;
        const wrapper = document.getElementById('hh-ui-wrapper');

        root.style.setProperty('--hh-p-bg1', sync.primaryColorFirst);
        root.style.setProperty('--hh-p-bg-mid', sync.primaryColorMiddle);
        root.style.setProperty('--hh-p-bg-end', sync.primaryColorEnd);
        root.style.setProperty('--hh-p-txt', sync.primaryTextColor);
        root.style.setProperty('--hh-p-border', sync.primaryBorderColor);

        root.style.setProperty('--hh-s-bg1', sync.secondaryColorFirst);
        root.style.setProperty('--hh-s-bg-mid', sync.secondaryColorMiddle);
        root.style.setProperty('--hh-s-bg-end', sync.secondaryColorEnd);
        root.style.setProperty('--hh-s-txt', sync.secondaryTextColor);
        root.style.setProperty('--hh-s-border', sync.secondaryBorderColor);

        root.style.setProperty('--hh-id-bg1', sync.steamidColorFirst);
        root.style.setProperty('--hh-id-bg-mid', sync.steamidColorMiddle);
        root.style.setProperty('--hh-id-bg-end', sync.steamidColorEnd);
        root.style.setProperty('--hh-id-txt', sync.steamidTextColor);


        if (sync.enabled === false) {
            document.body.classList.add('hh-disabled');
            if (wrapper) wrapper.style.display = 'none'; 
            stripHighlights(); 
        } else {
            document.body.classList.remove('hh-disabled');
            if (wrapper) wrapper.style.display = 'flex'; 
        }
    };

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === "EXECUTE_COMMAND") {
            let shouldAutoSubmit = false;
            if (msg.cmd.startsWith('kick') && msg.isRacing) shouldAutoSubmit = true;
            if (msg.cmd.startsWith('ban') && msg.isProcessingQueue) shouldAutoSubmit = true;
            if (msg.cmd.startsWith('message')) shouldAutoSubmit = true;
            if (msg.cmd.startsWith('restart')) shouldAutoSubmit = true;
            if (msg.cmd.startsWith('users')) shouldAutoSubmit = true;

            if (msg.autoSubmit) shouldAutoSubmit = true;

            const input = document.getElementById("ContentPlaceHolderMain_ServiceWebConsoleInput1_TextBoxCommand");
            if (input) {
                injectToInput(msg.cmd, shouldAutoSubmit);
            }
        }
        if (msg.action === "updateColors") applyStyles(msg);
        if (msg.action === "toggle" || msg.action === "updateKeywords") init();
        if (msg.action === "updateKeywordsOnly") {
            KEYWORDS = msg.keywords || KEYWORDS;
            SECONDARYWORDS = msg.secondarykeywords || SECONDARYWORDS;
        }
		if (msg.action === "muteAll") {
			isMuted = msg.value === true;
			updateAudioUI();
		}
		if (msg.action === "update") {
			if (msg.settings && msg.settings.preferredLanguage) {
				initLocalization(msg.settings.preferredLanguage).then(() => {
					
					const toolbar = document.getElementById('hh-toolbar');
					if (toolbar) {
						toolbar.remove();
						createToolbar();
					}

					updateHeartbeat();
					updateRaceUI(isRacing);

					const queueContainer = document.getElementById('hh-queue-container');
					if (queueContainer) {
						queueContainer.remove();
						updateQueueDisplay();
					}

					if (document.getElementById('hh-player-panel')) {
						document.getElementById('hh-player-panel').remove();
						renderList = null; 
						togglePlayerList(); 
					}

					const helpView = document.getElementById('hh-help-view');
					if (helpView) {
						const wasOpen = helpView.style.display !== 'none';
						helpView.remove();
						if (wasOpen) openHelpWindow();
					}

					const modView = document.getElementById('hh-mod-view');
					if (modView) {
						const wasOpen = modView.style.display !== 'none';
						modView.remove();
						if (wasOpen) openModLog();
					}

					const chatView = document.getElementById('hh-chat-view');
					if (chatView) {
						const wasOpen = chatView.style.display !== 'none';
						const currentId = window.currentViewedId;
						chatView.remove();
						
						if (wasOpen) {
							if (currentId && currentId !== 'ALL' && NAME_MAP[currentId]) {
								openPlayerChat(currentId, NAME_MAP[currentId].name);
							} else {
								openChatSelector();
							}
						}
					}

					if (typeof actionMenu !== 'undefined' && actionMenu) {
						actionMenu.style.display = 'none';
					}
				});
			}
		}
    });

    function bootstrapOnlineFromHistory() {
        const now = Date.now();

        Object.values(NAME_MAP).forEach(p => {
            p.online = false;
            p.lastSeen = 0;
        });

        document.querySelectorAll('tr, div.log-line, pre, span').forEach(el => {
            const text = (el.innerText || "").trim();
            if (!text) return;

            processJoinLeaveFromText(text);
            processChatLog(text);

			if (text.toLowerCase().includes("kicked") || text.toLowerCase().includes("banned") || text.toLowerCase().includes("suspended")) {
				processModLog(text);
}
        });

        Object.values(NAME_MAP).forEach(p => {
            if (p.lastSeen && !p.online) {
                p.online = true;
                p.lastSeen = now;
            }
        });

        saveRegistry();
    }

    function scan() {
        if (!document.body || document.body.classList.contains('hh-disabled')) return;

        const logRoot = document.querySelector('pre, #ConsoleOutput, .log-container') || document.body;
        let dataChanged = false;
        let tableFoundInThisScan = false;

        const fullText = (logRoot.innerText || "").replace(/[\u00a0\t]/g, ' ');
        const lines = fullText.split('\n');

        lines.forEach(line => {
            const txt = line.trim();
            if (!txt) return;

            const tableMatch = txt.match(/^\s*(\d+)\s+(.+?)\s+(\d{17})\s+(vip|admin|moderator|default|leader)(?:\s+|$)/i);
            const logMatch = txt.match(/(joined|left).*?(\d+),?\s+(.*?)\s*\(id:\s*(\d{17})\)/i);

            if (tableMatch) {
                tableFoundInThisScan = true;
                const id = tableMatch[3];
                const role = tableMatch[4].toLowerCase();

                if (!NAME_MAP[id] || !NAME_MAP[id].online) {
                    NAME_MAP[id] = {
                        name: tableMatch[2].trim(),
                        connId: tableMatch[1],
                        online: true,
                        role: role, 
                        lastSeen: Date.now()
                    };
                    dataChanged = true;
                } else {
                    NAME_MAP[id].lastSeen = Date.now();
                }
            } else if (logMatch) {
                const id = logMatch[4];
                const existing = NAME_MAP[id] || {};
                const joined = logMatch[1].toLowerCase().includes('joined');

                if (existing.online !== joined) {
                    NAME_MAP[id] = {
                        name: logMatch[3].trim() || existing.name || getI18nMsg("name_unknown"),
                        connId: logMatch[2] || existing.connId,
                        online: joined,
                        lastSeen: joined ? Date.now() : (existing.lastSeen || 0)
                    };
                    dataChanged = true;
                }
            }
        });

        if (dataChanged) {
            saveRegistry();
            if (renderList) renderList(document.getElementById('hh-player-search')?.value || "");
            updateRaceUI(isRacing);
        }

        const p = KEYWORDS.filter(k => k.enabled !== false).map(k => typeof k === 'string' ? k : k.text).filter(Boolean);
        const s = SECONDARYWORDS.filter(k => k.enabled !== false).map(k => typeof k === 'string' ? k : k.text).filter(Boolean);
        const allWords = [...p, ...s].sort((a, b) => b.length - a.length);

        const escape = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
        const wordPattern = allWords.map(escape).join('|');
        const regex = new RegExp(`(\\b\\d{17}\\b|${ROLE_PATTERN}${wordPattern ? '|' + wordPattern : ''})`, "gi");

        const walker = document.createTreeWalker(logRoot, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => {
                if (n.parentElement.classList.contains('hh-highlight') ||
                    n.parentElement.classList.contains('.hh-secondaryhighlight') ||
                    n.parentElement.classList.contains('hh-idhighlight')) {
                    return NodeFilter.FILTER_REJECT;
                }
                const parent = n.parentElement;
                if (!parent) return NodeFilter.FILTER_REJECT;
                const isUI = parent.closest(
                    ".hh-highlight, .hh-idhighlight, .hh-secondaryhighlight, .hh-role-force-white, " +
                    "#hh-ui-wrapper, #hh-player-panel, .hh-toast, #hh-chat-view, .hh-action-menu, " + 
					".hh-mod-view, .hh-chat-content, script, style, textarea, input"
                );
                return isUI ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
            }
        });

        const nodes = [];
        let n;
        while (n = walker.nextNode()) nodes.push(n);

        nodes.forEach(node => {
            const text = node.nodeValue;
            if (!regex.test(text)) return;

            const fragment = document.createDocumentFragment();
            let lastIndex = 0;
            regex.lastIndex = 0;
            let match;

            while ((match = regex.exec(text)) !== null) {
                fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
                const span = document.createElement('span');
                const m = match[0];
                const lower = m.toLowerCase();

                if (m.length === 17 && /^\d+$/.test(m)) {
                    const data = NAME_MAP[m];
                    span.className = `hh-idhighlight ${(data && data.online) ? 'hh-online' : 'hh-offline'}`;
                    span.textContent = m;
                } else if (ROLE_WORDS.has(lower)) {
                    span.className = 'hh-role-force-white';
                    span.textContent = m;
                } else {
                    const isPrimary = p.some(k => new RegExp(escape(k), 'i').test(m));
                    span.className = isPrimary ? 'hh-highlight' : 'hh-secondaryhighlight';
                    span.textContent = m;
                }
                fragment.appendChild(span);
                lastIndex = regex.lastIndex;
            }
            fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
            node.replaceWith(fragment);
        });

        return tableFoundInThisScan;
    }

    const handleMenuClick = (ev, data, sid) => {
        const item = ev.target.closest('.hh-menu-row, .hh-submenu-item');
        if (!item || item.classList.contains('disabled') || item.getAttribute('data-type') === 'parent') return;

        loadRegistry();

        const currentData = NAME_MAP[sid] || data;

        const type = item.getAttribute('data-type'),
            conn = item.getAttribute('data-conn');
        let dur = item.getAttribute('data-dur');

        if (type === 'kick') {
            safeSendMessage({action: "PROXY_COMMAND", cmd: `kick ${conn}`});
        } else if (type === 'unban') {
            safeSendMessage({action: "PROXY_COMMAND", cmd: `unban ${sid}`});
        } else if (type === 'role') {
            const roleArg = item.getAttribute('data-role');
			if( roleArg ) handleModAction('role', sid, {role: roleArg || 'default'});
			else {
                let cmd = `role ${sid}`;
                safeSendMessage({action: "PROXY_COMMAND", cmd: cmd});
                showToast(getI18nMsg("toast_checking_role"));
            }
        } else if (type === 'ban') {
            if (dur === "custom") {
                dur = prompt(getI18nMsg("prompt_duration"));
                if (!dur || isNaN(dur)) return;
            }
			handleModAction(type, sid, {duration: dur || PERMA_DUR});
        } else if (type === 'global_ban') {
			const cmd = `ban ${sid}`;
            handleModAction('ban', sid, { duration: dur || PERMA_DUR, name: currentData.name, global: true }); // Local execution + Clipboard
			safeSendMessage({ action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId() }); // Queue background tabs
			showToast("Global ban initiated via tab queue");
		} else if (type === 'global_unban') {
			const cmd = `unban ${sid}`;
            safeSendMessage({action: "PROXY_COMMAND", cmd: cmd, autoSubmit: true}); // Local unban
			safeSendMessage({ action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId() }); // Queue background tabs
			showToast("Global unban initiated via tab queue");
		} else if (type === 'global_role') {
            const roleArg = item.getAttribute('data-role') || 'default';
            const cmd = `role ${sid},${roleArg}`;
            safeSendMessage({action: "PROXY_COMMAND", cmd: cmd, autoSubmit: true}); // Local
            safeSendMessage({action: "GLOBAL_COMMAND", cmd: cmd, excludeId: getServiceId()}); // Queue
            showToast(`Global role (${roleArg}) initiated via tab queue`);
		} else if (type === 'msg') {
            const msgText = item.getAttribute('data-text');

            let finalText = msgText.replace('{player}', currentData.name);

            const cmd = `message ${finalText}`;
            safeSendMessage({action: "PROXY_COMMAND", cmd: cmd});
            showToast(getI18nMsg("toast_message_sent"));
        } else if (type === 'restart') {
            const cmd = `restart`
            safeSendMessage({action: "PROXY_COMMAND", cmd: cmd});
            showToast(getI18nMsg("toast_restarting"));
        } else if (type === 'lookup') {
            safeSendMessage({action: "OPEN_TAB", url: `https://steamcommunity.com/profiles/${sid}`});
        } else if (type === 'users') {
            const cmd = `users`
            safeSendMessage({action: "PROXY_COMMAND", cmd: cmd});
            showToast(getI18nMsg("submenu_user_listing"));
        } else if (type === 'chatlog') {
            openPlayerChat(sid, currentData.name);
        } else if (type === 'copy') {
            copyToClipboard(sid);
            showToast(getI18nMsg("toast_copied_id", [sid])); 
        }
        actionMenu.style.display = 'none';
    };

    document.addEventListener('contextmenu', (e) => {
		if (!isEnabled) return;

        const target = e.target.closest('.hh-idhighlight');
        if (!target) return;
        e.preventDefault();

        if (!actionMenu) {
            actionMenu = document.createElement('div');
            actionMenu.className = 'hh-action-menu';
            document.body.appendChild(actionMenu);
        }

        const sid = target.textContent.trim();
        const data = NAME_MAP[sid] || {name: getI18nMsg("offline_player"), connId: null, online: false};

        actionMenu.innerHTML = DOMPurify.sanitize(`
      <div class="hh-menu-header">
        <div class="hh-header-left"><span class="hh-status-dot ${data.online ? 'hh-status-online' : 'hh-status-offline'}"></span><span>${data.name}</span></div>
        <span id="hh-close-x">✕</span>
      </div>
	  <div class="hh-menu-row ${!data.online ? 'disabled' : ''}" data-type="kick" data-sid="${sid}" data-conn="${data.connId || ''}">${getI18nMsg("menu_kick")}</div>
      <div class="hh-menu-row" data-type="parent" id="hh-ban-row">${getI18nMsg("menu_ban")}
        <div class="hh-submenu" id="hh-ban-submenu">
          <div class="hh-submenu-item" data-type="ban" data-sid="${sid}" data-dur="${PERMA_DUR}" >${getI18nMsg("submenu_permanent_ban")}</div>
          <div class="hh-submenu-item" data-type="ban" data-sid="${sid}" data-dur="2880" >${getI18nMsg("submenu_ban_2880")}</div>
          <div class="hh-submenu-item" data-type="ban" data-sid="${sid}" data-dur="5000" >${getI18nMsg("submenu_ban_5000")}</div>
          <div class="hh-submenu-item" data-type="ban" data-sid="${sid}" data-dur="10000" >${getI18nMsg("submenu_ban_10000")}</div>
          <div class="hh-submenu-item" data-type="ban" data-sid="${sid}" data-dur="custom" >${getI18nMsg("submenu_ban_custom")}</div>
        </div>
      </div>
      <div class="hh-menu-row" data-type="unban" data-sid="${sid}">${getI18nMsg("menu_unban")}</div>
      
      <div class="hh-menu-row" data-type="parent" id="hh-role-row">${getI18nMsg("menu_role")}
         <div class="hh-submenu" id="hh-role-submenu">
             <div class="hh-submenu-item" data-type="role" data-sid="${sid}" data-role="">${getI18nMsg("submenu_check_status")}</div>
             <div class="hh-submenu-item" data-type="role" data-sid="${sid}" data-role="default">${getI18nMsg("submenu_set_default")}</div>
             <div class="hh-submenu-item" data-type="role" data-sid="${sid}" data-role="vip">${getI18nMsg("submenu_set_vip")}</div>
             <div class="hh-submenu-item" data-type="role" data-sid="${sid}" data-role="moderator">${getI18nMsg("submenu_set_moderator")}</div>
             <div class="hh-submenu-item" data-type="role" data-sid="${sid}" data-role="admin">${getI18nMsg("submenu_set_admin")}</div>
         </div>
      </div>

      <div class="hh-menu-row" data-type="parent">${getI18nMsg("global_actions") || 'Global Actions'}
         <div class="hh-submenu" id="hh-global-submenu">
             <div class="hh-submenu-item" data-type="global_ban" data-sid="${sid}" data-dur="${PERMA_DUR}">${getI18nMsg("global_ban") || 'Global Ban'}</div>
             <div class="hh-submenu-item" data-type="global_unban" data-sid="${sid}">${getI18nMsg("global_unban") || 'Global Unban'}</div>
             <div class="hh-submenu-item" data-type="global_role" data-sid="${sid}" data-role="default">${getI18nMsg("submenu_set_default")}</div>
             <div class="hh-submenu-item" data-type="global_role" data-sid="${sid}" data-role="vip">${getI18nMsg("submenu_set_vip")}</div>
             <div class="hh-submenu-item" data-type="global_role" data-sid="${sid}" data-role="moderator">${getI18nMsg("submenu_set_moderator")}</div>
             <div class="hh-submenu-item" data-type="global_role" data-sid="${sid}" data-role="admin">${getI18nMsg("submenu_set_admin")}</div>
         </div>                                                                                                                     
	  </div>

      <div class="hh-menu-row" data-type="parent" id="hh-message-row">${getI18nMsg("submenu_message")}
        <div class="hh-submenu" id="hh-message-submenu">
			${MESSAGES.filter(m => m.text.includes('{player}')).length > 0
            ? MESSAGES.filter(m => m.text.includes('{player}')).map(m => {
                const safeText = m.text.replace(/"/g, '&quot;');
                return `<div class="hh-submenu-item" data-type="msg" data-sid="${sid}" data-text="${safeText}">${m.label}</div>`;
            }).join('')
            : `<div class="hh-submenu-item disabled">${getI18nMsg("submenu_no_messages")}</div>`
        }
        </div>
      </div>
	  <div class="hh-menu-row" data-type="lookup" data-sid="${sid}">${getI18nMsg("menu_profile")}</div>
      <div class="hh-menu-row" data-type="copy" data-sid="${sid}">${getI18nMsg("menu_copy_id")}</div>
      <div class="hh-menu-row" data-type="chatlog" data-sid="${sid}">${getI18nMsg("menu_chat_logs")}</div>`);

        actionMenu.onclick = (ev) => handleMenuClick(ev, data, sid);

        actionMenu.style.display = 'flex';
        actionMenu.style.visibility = 'hidden';
        const menuWidth = 180;
        const menuHeight = actionMenu.offsetHeight;
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;
        const scrollY = window.pageYOffset;
        let x = e.pageX;
        let y = e.pageY;

        if (y + menuHeight > scrollY + viewportHeight) y = (scrollY + viewportHeight) - menuHeight - 10;
        if (y < scrollY) y = scrollY + 10;
        if (x + menuWidth > viewportWidth) x = viewportWidth - menuWidth - 10;

        const subWidth = 160;
        if (x + menuWidth + subWidth > viewportWidth) actionMenu.classList.add('hh-flip-submenu-x');
        else actionMenu.classList.remove('hh-flip-submenu-x');

        const roleRow = actionMenu.querySelector('#hh-role-row');
        const roleRowRect = roleRow.getBoundingClientRect();
        const subHeight = 220;

        if (roleRowRect.top + subHeight > viewportHeight) actionMenu.classList.add('hh-flip-submenu-y');
        else actionMenu.classList.remove('hh-flip-submenu-y');

        actionMenu.style.left = x + "px";
        actionMenu.style.top = y + "px";
        actionMenu.style.visibility = 'visible';
    }, true);

	// Global right-click listener for the Console Window
	document.addEventListener('contextmenu', (e) => {
		if (!isEnabled) return;

		if (e.target.closest('#hh-ui-wrapper, .hh-action-menu, .hh-chat-view, .hh-mod-view, .hh-toast')) return;

		if (e.target.closest('.hh-idhighlight')) return;

		if (e.target.closest('.hh-mod-line')) return;

		const isLogContext = window.location.href.includes("StreamFile.aspx") ||
							 window.location.href.includes("Proxy.ashx") ||
							 e.target.closest('pre, #ConsoleOutput, #consoleOutput, .log-container') ||
							 document.body; 
		if (isLogContext) {
			e.preventDefault();
			e.stopPropagation();
			const line = e.target.closest('tr, div, p');
			const selectedText = window.getSelection().toString().trim();
			const textToTranslate = selectedText || line.innerText;

			if (textToTranslate && textToTranslate.length > 1) {
				let tip = document.getElementById('hh-console-translation-tip');
				if (!tip) {
					tip = document.createElement('div');
					tip.id = 'hh-console-translation-tip';
					tip.style.cssText = `
						position: absolute; 
						color: #00ff88; 
						background: rgba(10, 10, 10, 0.95); 
						padding: 10px; 
						border-radius: 6px; 
						font-size: 13px; 
						z-index: 2147483647; 
						display: none; 
						border: 1px solid #00ff88; 
						max-width: 450px; 
						min-width: 150px;
						max-height: 300px;
						overflow-y: auto;
						white-space: pre-wrap; 
						word-wrap: break-word;
						font-style: italic; 
						box-shadow: 0 4px 15px rgba(0,0,0,0.8);
						pointer-events: auto;
					`;
					document.body.appendChild(tip);
				}
				const scrollY = window.scrollY;
				const viewportHeight = window.innerHeight;
				
				let topPos = e.pageY + 15;
				let leftPos = e.pageX + 5;

				if (e.clientY + 200 > viewportHeight) { 
					topPos = e.pageY - 150; 
				}

				if (e.clientX + 450 > window.innerWidth) {
					leftPos = e.pageX - 400;
				}

				tip.style.left = `${leftPos}px`;
				tip.style.top = `${topPos}px`;
				showTranslationMenu(e, textToTranslate, tip);
			}
		}
	}, true);


    document.addEventListener('pointerdown', primeAudio, true);
    document.addEventListener('click', primeAudio, true);

    document.addEventListener('click', (e) => {
        if (actionMenu && !actionMenu.contains(e.target)) actionMenu.style.display = 'none';
    });
    document.addEventListener('mouseup', (e) => {
        if (e.ctrlKey && e.button === 0) {
            const line = e.target.closest('tr, div, p');
            if (!line) return;
            let text = (line.innerText || "").replace(/^\d{2}:\d{2}:\d{2}\.\d{3}:\s*/g, "").replace(/Command:\s*/i, "").trim();
            const idMatch = text.match(/\b\d{17}\b/);
            if (idMatch && NAME_MAP[idMatch[0]]) text = text.replace("??", NAME_MAP[idMatch[0]].name);
            copyToClipboard(text);
            line.style.backgroundColor = 'rgba(255,255,255,0.2)';
            setTimeout(() => {
                line.style.backgroundColor = '';
            }, 200);
        }
    }, true);

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync') {
            chrome.storage.sync.get(null, (data) => {
                applyStyles(data);

                if (!isEnabled) {
                    if (window.hhObserver) window.hhObserver.disconnect();
                    stripHighlights();
                    document.querySelectorAll('.hh-toast').forEach(t => t.remove());
                    const wrapper = document.getElementById('hh-ui-wrapper');
                    if (wrapper) wrapper.style.display = 'none';
                    return;
                }

				if (changes.muteAll) {
					isMuted = changes.muteAll.newValue === true;
					updateAudioUI();
				}

                KEYWORDS = data.keywords || [];
                SECONDARYWORDS = data.secondarykeywords || [];
                MESSAGES = data.messages || [];

                if (changes.keywords || changes.secondarykeywords || changes.enabled) {
                    stripHighlights(); 
                    updateRegex();
                    if (data.enabled !== false) scan(); 
                }

                if (changes.messages) {
                    updateToolbarMessages(MESSAGES);
                }
            });
        }
    });

    const bootstrapRaceStatusFromHistory = () => {
        const logRoot = document.querySelector('pre, #ConsoleOutput, .log-container') || document.body;
        const rawText = logRoot.innerText || logRoot.textContent || "";

        const entries = rawText.split(/(?=\d{2}:\d{2}:\d{2}\.\d{3}:)/);

        let lastRaceEvent = null; 
        let lastTrackFound = getI18nMsg("race_track_none");

        entries.forEach(entry => {
            const line = entry.replace(/\u00a0/g, ' ').trim();
            const lowerLine = line.toLowerCase();

            if (lowerLine.includes("race started")) {
                lastRaceEvent = "STARTED";
            } else if (lowerLine.includes("race finished") || lowerLine.includes("race abandoned")) {
                lastRaceEvent = "STOPPED";
            }

            if (lowerLine.includes("loading level:")) {
                const match = line.match(/Loading\s+level:\s*([^(\n\r]+)/i);
                if (match && match[1]) {
                    lastTrackFound = match[1].trim();
                }
            }
        });

        if (lastRaceEvent === "STARTED") {
            isRacing = true;
            safeSendMessage({action: "SET_RACE_MODE", value: true});
            console.log("HH Bootstrap: Detected Race IN PROGRESS");
        } else {
            isRacing = false;
            safeSendMessage({action: "SET_RACE_MODE", value: false});
            console.log("HH Bootstrap: Detected No Active Race");
        }

        const trackEl = document.getElementById('hh-track-name');
        if (trackEl) trackEl.textContent = lastTrackFound;

        updateRaceUI(isRacing);
    };

    const isLogFrame = () => {
        return window.location.href.includes("StreamFile.aspx") ||
            window.location.href.includes("Proxy.ashx") ||
            !!document.querySelector('pre, .log-line, #ConsoleOutput');
    };

    const isUsersCommandOutputVisible = () => {
        const root = document.querySelector('pre, #ConsoleOutput, .log-container') || document.body;
        const text = root.innerText || "";
        return /player-id,\s*name/i.test(text);
    };

    const init = async () => {
        if (isInitializing) return;
        isInitializing = true;

        try {
            const isLogFrame = window.location.href.includes("StreamFile.aspx") ||
                window.location.href.includes("Proxy.ashx") ||
                !!document.querySelector('pre, .log-line, #ConsoleOutput');

            const sync = await chrome.storage.sync.get(null);
            isEnabled = sync.enabled !== false;

			await initLocalization(sync.preferredLanguage);
			
            KEYWORDS = sync.keywords || [];
            SECONDARYWORDS = sync.secondarykeywords || [];
            MESSAGES = sync.messages || [];
			isMuted = sync.muteAll === true;
		   
            if (!isLogFrame || !isEnabled) {
                isInitializing = false;
                return;
            }

            applyStyles(sync);
            loadRegistry();
            createToolbar();
            updateQueueDisplay();
            updateRegex();
			
			setInterval(updateHeartbeat, 5000);

            let logRoot = document.querySelector('pre, #ConsoleOutput, .log-container');
            let attempts = 0;
            while (!logRoot && attempts < 40) {
                await new Promise(r => setTimeout(r, 50));
                logRoot = document.querySelector('pre, #ConsoleOutput, .log-container');
                attempts++;
            }
            if (!logRoot) logRoot = document.body;

            updateHeartbeat();
            scan();
            if (window.hhObserver) window.hhObserver.disconnect();
            window.hhObserver = new MutationObserver((mutations) => {
                let shouldRescan = false;
                for (const mutation of mutations) {
                    if (mutation.target.closest('[id^="hh-"]') || mutation.target.classList?.contains('hh-highlight')) continue;
                    
                    for (const node of mutation.addedNodes) {
                        if (node.textContent) {
                            scanForKeywords(node.textContent);
                            processChatLog(node.textContent);
							if (node.textContent.toLowerCase().includes("kicked") || node.textContent.toLowerCase().includes("banned") || node.textContent.toLowerCase().includes("suspended")) {
								processModLog(node.textContent);
							}
                            checkRaceStatus(node.textContent, false);
                            shouldRescan = true;
                        }
                    }
                }
                if (shouldRescan) {
                    clearTimeout(scanTimeout);
                    scanTimeout = setTimeout(scan, 50);
                }
				
            });
            window.hhObserver.observe(logRoot, {childList: true, subtree: true});

            if (!didBootstrap) {

                let historyWait = 0;
                while (logRoot.innerText.length < 50 && historyWait < 20) {
                    await new Promise(r => setTimeout(r, 100)); 
                    historyWait++;
                }

                buildChatHistoryFromDOM();
                bootstrapOnlineFromHistory();
                bootstrapRaceStatusFromHistory();
                updateRaceUI(isRacing);

                if (!isUsersCommandOutputVisible()) {
                    console.log("HH: No table found in history. Requesting 'users'...");
					const initialDelay = sync.cmdDelay || 1000;

					setTimeout(() => {
						safeSendMessage({ action: "PROXY_COMMAND", cmd: "users", autoSubmit: true });
					}, initialDelay);
                }
							
				chrome.storage.local.get(['isAdmin', 'apiKey'], (result) => {
					console.log("HH Admin Debug: Storage check completed.", result);
					if (result.isAdmin && result.apiKey) {
						initializeDatabaseOverlay(result.apiKey);
					} else {
						console.log("HH Admin Debug: Aborted. Admin is false or API key is missing.");
					}
				});
                didBootstrap = true;
            }

        } catch (e) {
            console.error("HH Init Error:", e);
        } finally {
            isInitializing = false;
        }
    };
    const startExtension = () => {
        if (!isLogFrame()) return;

        if (!document.body) {
            setTimeout(startExtension, 200);
            return;
        }
        init();
    };

    startExtension();



/**
 * Matrix Easter Egg for HH Monitor
 * Call enterTheMatrix() in the console to trigger
 */
const enterTheMatrix = () => {
	if (matrixInterval || matrixCanvas) {
        clearInterval(matrixInterval);
        matrixInterval = null;
        
        if (matrixCanvas) {
            matrixCanvas.remove();
            matrixCanvas = null;
        }
        
		showToast(getI18nMsg("toast_matrix_exit"));
        return; 
    }
	
	matrixCanvas = document.createElement('canvas');
    matrixCanvas.id = 'hh-matrix-canvas';
    Object.assign(matrixCanvas.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        width: '100%',
        height: '100%',
        zIndex: '2147483000', 
        background: '#000'
    });
    document.body.appendChild(matrixCanvas);

    const ctx = matrixCanvas.getContext('2d');
    let width = matrixCanvas.width = window.innerWidth;
    let height = matrixCanvas.height = window.innerHeight;

    const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$+-*/=%\"'#&_(),.;:?!\\|{}<>[]^~";
    const fontSize = 16;
    const columns = Math.floor(width / fontSize);
    const drops = new Array(columns).fill(1);

    const draw = () => {
        ctx.fillStyle = "rgba(0, 0, 0, 0.05)";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#0F0";
        ctx.font = fontSize + "px monospace";

        for (let i = 0; i < drops.length; i++) {
            const text = characters.charAt(Math.floor(Math.random() * characters.length));
            ctx.fillText(text, i * fontSize, drops[i] * fontSize);
            if (drops[i] * fontSize > height && Math.random() > 0.975) {
                drops[i] = 0;
            }
            drops[i]++;
        }
    };

    matrixInterval = setInterval(draw, 33);
	
	matrixCanvas.onclick = () => {
        clearInterval(matrixInterval);		
        matrixInterval = null;
        if (matrixCanvas) {
            matrixCanvas.remove();
            matrixCanvas = null;
        }
		showToast(getI18nMsg("toast_matrix_exit"));
    };
    showToast(getI18nMsg("toast_matrix_welcome"));
};


window.enterTheMatrix = enterTheMatrix;
// ==========================================
// --- ADMIN DATABASE OVERLAY MODULE ---
// ==========================================

const updateTooltipPosition = (tooltip) => {
    const playerPanel = document.getElementById('hh-player-panel');
    let rightOffset = 24; 
    
    if (playerPanel && playerPanel.offsetParent !== null) {
        rightOffset = playerPanel.offsetWidth + 24; 
    }

    tooltip.style.bottom = '24px';
    tooltip.style.right = `${rightOffset}px`;
    
    tooltip.style.top = 'auto';  
    tooltip.style.left = 'auto'; 
};

const initializeDatabaseOverlay = (apiKey) => {
    if (document.getElementById('hh-admin-tooltip')) return;

    if (!document.getElementById('hh-admin-styles')) {
        const style = document.createElement('style');
        style.id = 'hh-admin-styles';
        style.textContent = `
            @keyframes splut-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
            #hh-admin-tooltip { transition: border-color 0.2s ease; }
			.splut-link { 
                color: #c084fc; 
                font-family: monospace; 
                font-size: 10px; 
                margin-top: 4px; 
                display: inline-block; 
                text-decoration: none; 
                transition: color 0.2s; 
            }
            .splut-link:hover { 
                color: #d8b4fe; 
                text-decoration: underline; 
            }
        `;
        document.head.appendChild(style);
    }

    const tooltip = document.createElement('div');
    tooltip.id = 'hh-admin-tooltip';
    
    Object.assign(tooltip.style, {
        position: 'fixed', 
        display: 'none',
        margin: '0',          
        transform: 'none',    
        backgroundColor: '#0a0a0a',
        color: '#fff',
        border: '1px solid #27272a',
        borderRadius: '16px', 
        padding: '24px',
        boxShadow: '0 -10px 40px rgba(0, 0, 0, 0.95)', 
        zIndex: '2147483647',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
        width: '420px',
        maxHeight: 'calc(100vh - 48px)', 
        overflowY: 'auto', 
        pointerEvents: 'auto' 
    });

    document.documentElement.appendChild(tooltip);

    let isTooltipPinned = false;
	
    document.addEventListener('mouseover', (e) => {
        if (isTooltipPinned) return; 
        
        const target = e.target.closest('.hh-idhighlight');
        if (target) {
            const steamId = target.textContent.trim();
            showDbLoadingState(tooltip);
            fetchPlayerData(steamId, apiKey, tooltip);
        }
    });

    document.addEventListener('mouseout', (e) => {
        if (isTooltipPinned) return; 
        
        const target = e.target.closest('.hh-idhighlight');
        if (target) {
            tooltip.style.display = 'none';
        }
    });

    document.addEventListener('click', (e) => {
        const highlightTarget = e.target.closest('.hh-idhighlight');
        const tooltipTarget = e.target.closest('#hh-admin-tooltip');

        if (highlightTarget) {
            isTooltipPinned = true;
            tooltip.style.borderColor = '#a855f7';
            
            const steamId = highlightTarget.textContent.trim();
            showDbLoadingState(tooltip);
            fetchPlayerData(steamId, apiKey, tooltip);
        } 
        else if (!tooltipTarget && isTooltipPinned) {
            isTooltipPinned = false;
            tooltip.style.borderColor = '#27272a'; 
            tooltip.style.display = 'none';
        }
    });
};

async function fetchPlayerData(steamId, apiKey, tooltipElement) {
    const endpoint = `https://splutbot.com/api/get_player_stats.php?steamid=${steamId}`;

    try {
        const response = await fetch(endpoint, {
            method: 'GET',
            headers: {
                'X-Admin-API-Key': apiKey,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

        const data = await response.json();
        renderDbTooltipData(tooltipElement, data, steamId);

    } catch (error) {
        console.error("Admin DB Fetch Error:", error);
        tooltipElement.innerHTML = DOMPurify.sanitize(`<div style="color: #f43f5e; font-weight: bold; text-align: center;">Failed to load dossier for ${steamId}</div>`);
        updateTooltipPosition(tooltipElement);
    }
}

function showDbLoadingState(tooltip) {
    tooltip.innerHTML = DOMPurify.sanitize(`
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 10px 0;">
            <svg style="animation: splut-spin 1s linear infinite; height: 32px; width: 32px; color: #a855f7;" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                <circle style="opacity: 0.25;" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                <path style="opacity: 0.75;" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <h3 style="font-size: 14px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; font-style: italic; color: #c084fc; margin: 16px 0 4px 0;">Querying Database...</h3>
            <p style="font-size: 10px; color: #71717a; text-transform: uppercase; letter-spacing: 0.1em; margin: 0;">Compiling historical telemetry</p>
        </div>
    `);
    updateTooltipPosition(tooltip); 
    tooltip.style.display = 'block';
}

function formatTime(seconds) {
    if (!seconds || seconds <= 0) return "0h 0m";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h}h ${m}m`;
}

function renderDbTooltipData(tooltip, data, steamId) {
    const localName = typeof NAME_MAP !== 'undefined' && NAME_MAP[steamId] ? NAME_MAP[steamId].name : 'Unknown';
    const displayName = data.name !== 'Unknown Player' ? data.name : localName;

    const allServers = new Set([...Object.keys(data.roles || {}), ...Object.keys(data.bans || {})]);
    let nodesHtml = '';
    
    if (allServers.size > 0) {
        nodesHtml += `<div style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 24px; padding-bottom: 20px; border-bottom: 1px solid #27272a;">`;
        
        allServers.forEach(srv => {
            const role = (data.roles && data.roles[srv]) ? data.roles[srv] : 'Default';
            const ban = (data.bans && data.bans[srv]) ? data.bans[srv] : null;
            
            let roleColor = '#52525b';
            const rLower = role.toLowerCase();
            if (rLower === 'admin') roleColor = '#60a5fa';
            else if (rLower === 'moderator') roleColor = '#f43f5e';
            else if (rLower === 'vip') roleColor = '#34d399';

            let banBadge = '';
            let borderClass = 'border-color: #27272a; background: rgba(24, 24, 27, 0.5);'; 
            
            if (ban) {
                banBadge = `<div style="margin-top: 4px; font-size: 8px; font-weight: 700; text-transform: uppercase; color: #f87171;">BANNED</div>`;
                borderClass = 'border-color: rgba(127, 29, 29, 0.5); background: rgba(69, 10, 10, 0.3);';
            }

            nodesHtml += `
                <div style="${borderClass} border-style: solid; border-width: 1px; border-radius: 6px; padding: 6px 10px; min-width: 80px; text-align: center;">
                    <div style="font-size: 9px; color: #71717a; text-transform: uppercase; font-weight: 700;">${srv}</div>
                    <div style="font-size: 11px; font-weight: 700; color: ${roleColor};">${role.charAt(0).toUpperCase() + role.slice(1)}</div>
                    ${banBadge}
                </div>
            `;
        });
        nodesHtml += `</div>`;
    } else {
        nodesHtml += `<div style="margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #27272a;"></div>`;
    }

    const avgSession = data.stats.sessions > 0 ? formatTime(Math.floor(data.stats.total_time / data.stats.sessions)) : '0h 0m';

    tooltip.innerHTML = DOMPurify.sanitize(`
		<div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #27272a; padding-bottom: 16px; margin-bottom: 16px; gap: 24px;">
            <div style="min-width: 0; flex: 1;">
                <h2 style="font-size: 1.25rem; font-weight: 700; text-transform: uppercase; color: #fff; margin: 0; line-height: 1.2;">${displayName}</h2>
                <a href="https://splutbot.com/dossier.php?player=${data.steam_id}" target="_blank" rel="noopener noreferrer" class="splut-link" title="View Dossier">${data.steam_id}</a>
            </div>
            <div style="text-align: right; flex-shrink: 0;">
                <div style="font-size: 9px; color: #71717a; font-weight: 700; text-transform: uppercase;">Last Seen</div>
                <div style="color: #4ade80; font-family: monospace; font-size: 12px; margin-top: 2px;">${data.last_seen}</div>
            </div>
        </div>
	
        ${nodesHtml}

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px;">
            ${createStatBox("Time", formatTime(data.stats.total_time), "#c084fc")}
            ${createStatBox("Sessions", data.stats.sessions, "#fff")}
            ${createStatBox("Avg Ses", avgSession, "#fff")}
            ${createStatBox("Chats", data.stats.chats, "#38bdf8")}
            ${createStatBox("Kicked", data.stats.kicked_received, "#fb7185", true)}
            ${createStatBox("Susp.", data.stats.banned_received, "#f43f5e", true)}
            ${createStatBox("Kicks G", data.stats.kicks_given, "#a1a1aa")}
            ${createStatBox("Bans G", data.stats.bans_given, "#a1a1aa")}
        </div>
    `);
    
    if (typeof updateTooltipPosition === 'function') {
        updateTooltipPosition(tooltip);
    }
}

function createStatBox(label, value, color, isDanger = false) {
    const borderColor = isDanger ? "rgba(136, 19, 55, 0.3)" : "#27272a";
    return `
        <div style="display: flex; flex-direction: column; background: rgba(24, 24, 27, 0.3); border: 1px solid ${borderColor}; border-radius: 6px; padding: 8px;">
            <div style="font-size: 8px; color: #71717a; text-transform: uppercase; font-weight: 700;">${label}</div>
            <div style="color: ${color}; font-size: 14px; font-weight: 700;">${value}</div>
        </div>
    `;
}
// ==========================================
// --- END OF ADMIN DATABASE OVERLAY MODULE ---
// ==========================================

// ==========================================
// --- TAB QUEUE WORKER HOOK ---
// ==========================================
const urlParams = new URLSearchParams(window.location.search);
const autoCmd = urlParams.get('auto_cmd');

if (autoCmd) {
	const attemptInjection = setInterval(() => {
		let inputDoc = document;
		let input = inputDoc.getElementById("ContentPlaceHolderMain_ServiceWebConsoleInput1_TextBoxCommand") || 
					inputDoc.querySelector('input[id*="TextBoxCommand"]');
		
		if (!input) {
			const innerFrame = document.querySelector('iframe[src*="ServiceWebConsoleInput.aspx"]');
			if (innerFrame && innerFrame.contentDocument) {
				inputDoc = innerFrame.contentDocument;
				input = inputDoc.querySelector('input[name*="TextBoxCommand"]');
			}
		}

		if (input) {
			clearInterval(attemptInjection); 
			
			const inputWindow = inputDoc.defaultView;
			input.focus();
			
			const nativeSetter = Object.getOwnPropertyDescriptor(inputWindow.HTMLInputElement.prototype, "value")?.set;
			if (nativeSetter) {
				nativeSetter.call(input, autoCmd);
			} else {
				input.value = autoCmd;
			}

			input.dispatchEvent(new inputWindow.Event('input', {bubbles: true}));
			input.dispatchEvent(new inputWindow.Event('change', {bubbles: true}));
			
			setTimeout(() => {
				const kbdEventOpts = { bubbles: true, cancelable: true, keyCode: 13, which: 13, key: 'Enter' };
				input.dispatchEvent(new inputWindow.KeyboardEvent('keydown', kbdEventOpts));
				input.dispatchEvent(new inputWindow.KeyboardEvent('keypress', kbdEventOpts));
				input.dispatchEvent(new inputWindow.KeyboardEvent('keyup', kbdEventOpts));
				input.blur();
				
				console.log("[HH Worker] Command sent via KeyboardEvent, closing tab in 1.5s...");
				
				setTimeout(() => {
					chrome.runtime.sendMessage({ action: "WORKER_COMMAND_DONE" });
				}, 1500);
			}, 100);
		}
	}, 500);
	
	setTimeout(() => {
		clearInterval(attemptInjection);
		chrome.runtime.sendMessage({ action: "WORKER_COMMAND_DONE" });
	}, 10000);
}
})();