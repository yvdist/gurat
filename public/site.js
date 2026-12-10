(() => {
	const root = document.documentElement;
	const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

	const syncTheme = (t) => {
		for (const b of document.querySelectorAll("[data-theme-value]")) {
			b.setAttribute(
				"aria-pressed",
				String(b.getAttribute("data-theme-value") === t),
			);
		}
	};
	const setTheme = (t) => {
		try {
			localStorage.setItem("gurat-theme", t);
		} catch {}
		root.dataset.theme = t;
		syncTheme(t);
	};
	let initTheme = null;
	try {
		initTheme = localStorage.getItem("gurat-theme");
	} catch {}
	const currentTheme = () => (root.dataset.theme === "dark" ? "dark" : "light");
	syncTheme(
		initTheme === "light" || initTheme === "dark"
			? initTheme
			: matchMedia("(prefers-color-scheme: dark)").matches
				? "dark"
				: "light",
	);
	for (const b of document.querySelectorAll("[data-theme-value]")) {
		b.addEventListener("click", () => {
			const v = b.getAttribute("data-theme-value");
			if (v) setTheme(v);
		});
	}

	const overlay = document.querySelector("[data-menu-overlay]");
	const openers = document.querySelectorAll("[data-menu-open][aria-expanded]");
	let lastFocus = null;
	const openMenu = () => {
		if (!overlay) return;
		lastFocus = document.activeElement;
		overlay.removeAttribute("hidden");
		document.body.style.overflow = "hidden";
		for (const o of openers) o.setAttribute("aria-expanded", "true");
		const c = overlay.querySelector("[data-menu-close]");
		if (c instanceof HTMLElement) c.focus();
	};
	const closeMenu = () => {
		if (!overlay) return;
		overlay.setAttribute("hidden", "");
		document.body.style.overflow = "";
		for (const o of openers) o.setAttribute("aria-expanded", "false");
		if (lastFocus instanceof HTMLElement) lastFocus.focus();
	};
	for (const o of openers) o.addEventListener("click", openMenu);
	if (overlay) {
		for (const b of overlay.querySelectorAll("[data-menu-close]")) {
			b.addEventListener("click", closeMenu);
		}
		document.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && !overlay.hasAttribute("hidden")) closeMenu();
		});
		overlay.addEventListener("keydown", (e) => {
			if (e.key !== "Tab") return;
			const f = overlay.querySelectorAll(
				"a[href], button:not([disabled]), input:not([disabled])",
			);
			if (f.length === 0) return;
			const first = f[0];
			const last = f[f.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				if (last instanceof HTMLElement) last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				if (first instanceof HTMLElement) first.focus();
			}
		});
	}

	const copyBtn = document.querySelector("[data-copy-link]");
	if (copyBtn) {
		const url = copyBtn.getAttribute("data-copy-link");
		const done = copyBtn.getAttribute("data-copied") || "copied";
		const orig = copyBtn.textContent;
		copyBtn.addEventListener("click", () => {
			if (navigator.clipboard && url) {
				navigator.clipboard.writeText(url).then(() => {
					copyBtn.textContent = done;
					setTimeout(() => {
						copyBtn.textContent = orig;
					}, 2000);
				});
			}
		});
	}

	const bar = document.querySelector(".filter-bar");
	if (bar) {
		const pills = bar.querySelectorAll("[data-filter-tag]");
		const applyFilter = (tag) => {
			for (const p of pills) {
				p.setAttribute(
					"aria-pressed",
					String(p.getAttribute("data-filter-tag") === tag),
				);
			}
			for (const row of document.querySelectorAll(".archive-row[data-tag]")) {
				const show = tag === "all" || row.getAttribute("data-tag") === tag;
				row.toggleAttribute("hidden", !show);
			}
			for (const grp of document.querySelectorAll(".year-group")) {
				const vis = grp.querySelectorAll(
					".archive-row[data-tag]:not([hidden])",
				);
				grp.toggleAttribute("hidden", vis.length === 0);
			}
		};
		for (const p of pills) {
			p.addEventListener("click", () =>
				applyFilter(p.getAttribute("data-filter-tag") || "all"),
			);
		}
	}

	// Cursor-follow archive cover preview on desktop pointers
	if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
		for (const row of document.querySelectorAll(".archive-row")) {
			const img = row.querySelector(".row-preview");
			if (!(img instanceof HTMLElement)) continue;
			img.classList.add("is-floating");
			row.addEventListener("mousemove", (e) => {
				if (!(e instanceof MouseEvent)) return;
				const x = Math.min(window.innerWidth - 260, e.clientX + 24);
				const y = Math.max(
					16,
					Math.min(window.innerHeight - 170, e.clientY - 75),
				);
				img.style.setProperty("--px", `${x}px`);
				img.style.setProperty("--py", `${y}px`);
			});
		}
	}

	// Reading progress bar + live reading time remaining + cover parallax
	const progress = document.querySelector(".reading-progress");
	const article = document.querySelector(".article-body");
	const remainingEl = document.querySelector("[data-reading-remaining]");
	const totalMinutes = Number(
		remainingEl?.getAttribute("data-total-minutes") || "1",
	);
	const parallaxImgs = reducedMotion
		? []
		: [
				...document.querySelectorAll(
					".post-cover img, .article-body .layout-full img",
				),
			];

	if (
		(progress instanceof HTMLElement && article instanceof HTMLElement) ||
		parallaxImgs.length > 0
	) {
		let ticking = false;
		const updateScroll = () => {
			ticking = false;
			if (progress instanceof HTMLElement && article instanceof HTMLElement) {
				const rect = article.getBoundingClientRect();
				const total = Math.max(
					1,
					article.offsetHeight - window.innerHeight * 0.6,
				);
				const ratio = Math.min(1, Math.max(0, (-rect.top + 80) / total));
				progress.style.transform = `scaleX(${ratio.toFixed(4)})`;
				if (remainingEl) {
					if (ratio >= 0.95) {
						remainingEl.textContent = "FIN.";
					} else {
						const left = Math.max(1, Math.ceil(totalMinutes * (1 - ratio)));
						remainingEl.textContent = `~${left} MIN LEFT`;
					}
				}
			}
			for (const img of parallaxImgs) {
				if (!(img instanceof HTMLElement)) continue;
				const rect = img.getBoundingClientRect();
				const vh = window.innerHeight || 800;
				if (rect.bottom < -100 || rect.top > vh + 100) continue;
				const center = (rect.top + rect.height / 2) / vh - 0.5;
				const shift = Math.max(-18, Math.min(18, center * -26));
				img.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0) scale(1.04)`;
			}
		};
		window.addEventListener(
			"scroll",
			() => {
				if (!ticking) {
					ticking = true;
					requestAnimationFrame(updateScroll);
				}
			},
			{ passive: true },
		);
		updateScroll();
	}

	// Living Monograph quiet reveal for editorial anchors below the fold
	if (!reducedMotion && "IntersectionObserver" in window) {
		const targets = document.querySelectorAll(
			".article-body > h2, .article-body > h3, .article-body > h4, .article-body > figure, .article-body > blockquote, .article-body > .pullquote, .article-body > pre, .article-body > hr, .index-row",
		);
		const vh = window.innerHeight || 800;
		const revealIo = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						entry.target.classList.add("is-visible");
						revealIo.unobserve(entry.target);
					}
				}
			},
			{ rootMargin: "0px 0px -8% 0px", threshold: 0.02 },
		);
		for (const el of targets) {
			const rect = el.getBoundingClientRect();
			if (rect.top > vh * 0.9) {
				el.classList.add("reveal-ready");
				revealIo.observe(el);
			}
		}
	}

	// Active TOC highlight
	const tocLinks = [...document.querySelectorAll(".toc a[href^='#']")];
	if (tocLinks.length > 0 && "IntersectionObserver" in window) {
		const byId = new Map();
		for (const a of tocLinks) {
			const id = (a.getAttribute("href") || "").slice(1);
			if (id) byId.set(id, a);
		}
		const headings = [...byId.keys()]
			.map((id) => document.getElementById(id))
			.filter(Boolean);
		if (headings.length > 0) {
			const setActive = (id) => {
				for (const a of tocLinks) {
					const active = a.getAttribute("href") === `#${id}`;
					a.classList.toggle("is-active", active);
					if (active) a.setAttribute("aria-current", "location");
					else a.removeAttribute("aria-current");
				}
			};
			const io = new IntersectionObserver(
				(entries) => {
					for (const entry of entries) {
						if (entry.isIntersecting) {
							setActive(entry.target.id);
							break;
						}
					}
				},
				{ rootMargin: "-15% 0px -70% 0px", threshold: 0 },
			);
			for (const h of headings) io.observe(h);
		}
	}

	// Quiet Reader Controls (Font Size S/M/L + Focus Reading)
	const fontBtns = document.querySelectorAll("[data-font-size]");
	const applyFontSize = (size) => {
		if (size === "sm" || size === "lg") root.dataset.fontSize = size;
		else delete root.dataset.fontSize;
		for (const b of fontBtns) {
			b.setAttribute(
				"aria-pressed",
				String((b.getAttribute("data-font-size") || "md") === size),
			);
		}
	};
	if (fontBtns.length > 0) {
		let savedSize = "md";
		try {
			savedSize = localStorage.getItem("gurat-font") || "md";
		} catch {}
		applyFontSize(savedSize);
		for (const b of fontBtns) {
			b.addEventListener("click", () => {
				const s = b.getAttribute("data-font-size") || "md";
				try {
					localStorage.setItem("gurat-font", s);
				} catch {}
				applyFontSize(s);
			});
		}
	}

	const focusBtn = document.querySelector("[data-focus-reading]");
	if (focusBtn) {
		focusBtn.addEventListener("click", () => {
			const next = root.dataset.readingFocus !== "true";
			if (next) root.dataset.readingFocus = "true";
			else delete root.dataset.readingFocus;
			focusBtn.setAttribute("aria-pressed", String(next));
		});
	}

	// Shareable Quote Selection ("Gurat Quote")
	const quotePill = document.getElementById("quote-pill");
	if (
		quotePill instanceof HTMLButtonElement &&
		article instanceof HTMLElement
	) {
		let activeQuote = "";
		const hidePill = () => {
			quotePill.hidden = true;
			activeQuote = "";
		};
		const updateQuotePill = () => {
			const sel = window.getSelection();
			if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
				hidePill();
				return;
			}
			const range = sel.getRangeAt(0);
			if (!article.contains(range.commonAncestorContainer)) {
				hidePill();
				return;
			}
			const text = sel.toString().replaceAll(/\s+/g, " ").trim();
			if (text.length < 12 || text.length > 400) {
				hidePill();
				return;
			}
			const rect = range.getBoundingClientRect();
			if (rect.width === 0 && rect.height === 0) {
				hidePill();
				return;
			}
			activeQuote = text;
			const x = Math.min(
				window.innerWidth - 90,
				Math.max(90, rect.left + rect.width / 2),
			);
			const y = Math.max(54, rect.top);
			quotePill.style.left = `${x}px`;
			quotePill.style.top = `${y}px`;
			quotePill.textContent = "COPY QUOTE";
			quotePill.hidden = false;
		};
		document.addEventListener("mouseup", () => setTimeout(updateQuotePill, 10));
		document.addEventListener("keyup", () => setTimeout(updateQuotePill, 10));
		quotePill.addEventListener("click", () => {
			if (!activeQuote || !navigator.clipboard) return;
			const author =
				quotePill.getAttribute("data-author") || "Yudistira Eka Pratama";
			const formatted = `“${activeQuote}” — ${author} (${window.location.href})`;
			navigator.clipboard.writeText(formatted).then(() => {
				quotePill.textContent = "COPIED ✓";
				setTimeout(() => {
					window.getSelection()?.removeAllRanges();
					hidePill();
				}, 1100);
			});
		});
	}

	// Photo Lightbox (Cover + Article Figures)
	const lightbox = document.getElementById("photo-lightbox");
	if (lightbox instanceof HTMLDialogElement) {
		const lbImg = lightbox.querySelector("img");
		const lbCap = lightbox.querySelector("figcaption");
		const lbClose = lightbox.querySelector("[data-lightbox-close]");
		for (const img of document.querySelectorAll(
			".post-cover img, .article-body figure img",
		)) {
			img.addEventListener("click", () => {
				if (
					!(img instanceof HTMLImageElement) ||
					!(lbImg instanceof HTMLImageElement)
				)
					return;
				lbImg.src = img.currentSrc || img.src;
				lbImg.alt = img.alt;
				const fig = img.closest("figure");
				const cap = fig?.querySelector("figcaption")?.textContent ?? "";
				if (lbCap) lbCap.textContent = cap;
				lightbox.showModal();
			});
		}
		lbClose?.addEventListener("click", () => lightbox.close());
		lightbox.addEventListener("click", (e) => {
			if (e.target === lightbox) lightbox.close();
		});
	}

	// Reader Keyboard Shortcuts (t = theme, / = search, Left/Right = prev/next)
	document.addEventListener("keydown", (e) => {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		const t = e.target;
		if (
			t instanceof HTMLElement &&
			(t.tagName === "INPUT" ||
				t.tagName === "TEXTAREA" ||
				t.tagName === "SELECT" ||
				t.isContentEditable)
		) {
			return;
		}
		if (overlay && !overlay.hasAttribute("hidden")) return;
		if (document.querySelector("dialog[open]")) return;

		if (e.key.toLowerCase() === "t") {
			setTheme(currentTheme() === "dark" ? "light" : "dark");
		} else if (e.key === "/") {
			const searchInput = document.querySelector(
				".writing-search input, .search-form input",
			);
			e.preventDefault();
			if (searchInput instanceof HTMLInputElement) searchInput.focus();
			else window.location.href = "/search";
		} else if (e.key === "ArrowLeft") {
			const prev = document.querySelector("[data-nav-prev]");
			if (prev instanceof HTMLAnchorElement) window.location.href = prev.href;
		} else if (e.key === "ArrowRight") {
			const next = document.querySelector("[data-nav-next]");
			if (next instanceof HTMLAnchorElement) window.location.href = next.href;
		}
	});
})();
