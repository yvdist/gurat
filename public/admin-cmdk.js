(() => {
	const dialog = document.getElementById("admin-cmdk");
	const openBtn = document.querySelector("[data-cmdk-open]");
	const input = document.getElementById("admin-cmdk-input");
	const list = document.getElementById("admin-cmdk-list");
	let cachedPosts = null;

	const STATIC_ITEMS = [
		{ label: "New Post", meta: "Action", href: "/admin/posts/new" },
		{ label: "Dashboard", meta: "Page", href: "/admin" },
		{ label: "All Posts", meta: "Page", href: "/admin/posts" },
		{ label: "Tags", meta: "Page", href: "/admin/tags" },
		{ label: "Media Library", meta: "Page", href: "/admin/media" },
		{
			label: "Settings & About Profile",
			meta: "Page",
			href: "/admin/settings",
		},
		{ label: "View Public Site ↗", meta: "External", href: "/" },
	];

	function renderItems(q) {
		if (!list) return;
		const needle = q.trim().toLowerCase();
		const items = [];
		for (const item of STATIC_ITEMS) {
			if (
				needle === "" ||
				item.label.toLowerCase().includes(needle) ||
				item.meta.toLowerCase().includes(needle)
			) {
				items.push(item);
			}
		}
		if (cachedPosts) {
			for (const p of cachedPosts) {
				if (
					needle === "" ||
					p.title.toLowerCase().includes(needle) ||
					p.slug.toLowerCase().includes(needle)
				) {
					items.push({
						label: p.title || "(untitled)",
						meta: `${p.status.toUpperCase()} · /${p.slug}`,
						href: `/admin/posts/${p.id}`,
					});
				}
			}
		}
		list.replaceChildren();
		for (const item of items.slice(0, 12)) {
			const li = document.createElement("li");
			const a = document.createElement("a");
			a.href = item.href;
			const titleSpan = document.createElement("span");
			titleSpan.textContent = item.label;
			const metaSpan = document.createElement("span");
			metaSpan.className = "admin-cmdk-meta";
			metaSpan.textContent = item.meta;
			a.append(titleSpan, metaSpan);
			li.appendChild(a);
			list.appendChild(li);
		}
		if (items.length === 0) {
			const li = document.createElement("li");
			li.className = "admin-cmdk-empty";
			li.textContent = "No matching pages or posts.";
			list.appendChild(li);
		}
	}

	async function openCmdk() {
		if (!(dialog instanceof HTMLDialogElement)) return;
		dialog.showModal();
		if (input instanceof HTMLInputElement) {
			input.value = "";
			input.focus();
		}
		renderItems("");
		if (!cachedPosts) {
			try {
				const res = await fetch("/admin/api/posts?limit=50");
				if (res.ok) {
					const data = await res.json();
					cachedPosts = data.posts || [];
					renderItems(input instanceof HTMLInputElement ? input.value : "");
				}
			} catch {}
		}
	}

	openBtn?.addEventListener("click", openCmdk);
	input?.addEventListener("input", () => {
		renderItems(input instanceof HTMLInputElement ? input.value : "");
	});
	dialog?.addEventListener("click", (e) => {
		if (e.target === dialog && dialog instanceof HTMLDialogElement)
			dialog.close();
	});

	document.addEventListener("keydown", (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
			const active = document.activeElement;
			const inTiptap =
				active instanceof HTMLElement && Boolean(active.closest(".tiptap"));
			if (inTiptap && !e.shiftKey) return;
			e.preventDefault();
			if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close();
			else void openCmdk();
		}
	});

	for (const btn of document.querySelectorAll("[data-copy-post-url]")) {
		btn.addEventListener("click", () => {
			const path = btn.getAttribute("data-copy-post-url");
			if (!path || !navigator.clipboard) return;
			const url = `${window.location.origin}${path}`;
			navigator.clipboard.writeText(url).then(() => {
				const prev = btn.textContent;
				btn.textContent = "Copied";
				setTimeout(() => {
					btn.textContent = prev;
				}, 1500);
			});
		});
	}

	for (const btn of document.querySelectorAll("[data-duplicate-post]")) {
		btn.addEventListener("click", async () => {
			const id = btn.getAttribute("data-duplicate-post");
			if (!id) return;
			btn.setAttribute("disabled", "true");
			try {
				const res = await fetch(`/admin/api/posts/${id}/duplicate`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: "{}",
				});
				if (res.ok) {
					const data = await res.json();
					window.location.href = `/admin/posts/${data.post.id}`;
					return;
				}
			} catch {}
			btn.removeAttribute("disabled");
		});
	}
})();
