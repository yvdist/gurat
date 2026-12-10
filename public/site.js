(() => {
	const root = document.documentElement;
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
	let init = null;
	try {
		init = localStorage.getItem("gurat-theme");
	} catch {}
	syncTheme(
		init === "light" || init === "dark"
			? init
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

	const progress = document.querySelector(".reading-progress");
	const article = document.querySelector(".article-body");
	if (progress instanceof HTMLElement && article instanceof HTMLElement) {
		let ticking = false;
		const updateProgress = () => {
			ticking = false;
			const rect = article.getBoundingClientRect();
			const total = Math.max(
				1,
				article.offsetHeight - window.innerHeight * 0.6,
			);
			const passed = Math.min(Math.max(0, -rect.top + 80), total);
			progress.style.transform = `scaleX(${(passed / total).toFixed(4)})`;
		};
		window.addEventListener(
			"scroll",
			() => {
				if (!ticking) {
					ticking = true;
					requestAnimationFrame(updateProgress);
				}
			},
			{ passive: true },
		);
		updateProgress();
	}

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
})();
