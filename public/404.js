(async function () {
        const path = window.location.pathname.replace(/^\/+|\/+$/g, "");
        const title = document.getElementById("redirect-title");
        const message = document.getElementById("redirect-message");
        if (!path || path.includes("/")) { title.textContent = "That link isn’t here."; message.textContent = "Check the address, or head home for the latest links."; return; }
        try {
          const response = await fetch("/api/links", { cache: "no-store" });
          const links = await response.json();
          const link = links.find(function (item) { return item.slug.toLowerCase() === path.toLowerCase(); });
          if (!link) { title.textContent = "That link isn’t here."; message.textContent = "Check the address, or head home for the latest links."; return; }
          title.textContent = "On your way to " + link.label + "…";
          message.textContent = "Redirecting now.";
          window.location.replace(link.url);
        } catch (error) { title.textContent = "Something went sideways."; message.textContent = "The link directory could not be loaded."; }
      }());
