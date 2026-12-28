const takeoutPreloader = document.querySelector("#takeout-preloader");
const bagFillLevel = document.querySelector("#bag-fill-level");
const bagWrapper = document.querySelector("#bag-wrapper");

if (takeoutPreloader && bagFillLevel && bagWrapper) {
  let progress = 0;
  let pageFullyLoaded = document.readyState === "complete";

  window.addEventListener(
    "load",
    () => {
      pageFullyLoaded = true;
    },
    { once: true },
  );

  const loadingInterval = window.setInterval(() => {
    if (!pageFullyLoaded && progress < 85) {
      progress = Math.min(85, progress + Math.floor(Math.random() * 6) + 2);
    } else if (pageFullyLoaded) {
      progress = Math.min(100, progress + 5);
    }

    const currentY = 135 - (progress / 100) * (135 - 34);
    bagFillLevel.setAttribute("y", String(currentY));

    if (progress === 100) {
      window.clearInterval(loadingInterval);
      bagWrapper.classList.add("is-full");

      window.setTimeout(() => {
        takeoutPreloader.classList.add("loaded");
        window.setTimeout(() => takeoutPreloader.remove(), 500);
      }, 400);
    }
  }, 45);
}

const menuCards = Array.from(document.querySelectorAll(".food-card"));
const categoryTabs = Array.from(document.querySelectorAll(".category-tab"));
const cartCount = document.querySelector(".cart-count");
const cartItems = document.querySelector("#cart-items");
const cartSubtotal = document.querySelector("#cart-subtotal");
const orderDrawer = document.querySelector("#order-drawer");
const drawerBackdrop = document.querySelector("#drawer-backdrop");
const submitOrderButton = document.querySelector("#submit-order");
const orderFeedback = document.querySelector("#order-feedback");
const cart = new Map();
const cartDiscount = document.querySelector("#cart-discount");
const cartTotal = document.querySelector("#cart-total");
const discountRow = document.querySelector("#discount-row");
const deliveryRow = document.querySelector("#delivery-row");
const deliveryFeeDisplay = document.querySelector("#delivery-fee");
const fulfillmentEstimate = document.querySelector("#fulfillment-estimate");
const promoFeedback = document.querySelector("#promo-feedback");
const promoForm = document.querySelector("#promo-form");
const dishModal = document.querySelector("#dish-modal");
const toast = document.createElement("div");
let discountApplied = false;
let fulfillment = "pickup";
let selectedDish = null;
let returnFocus = null;

toast.className = "toast";
toast.setAttribute("role", "status");
toast.setAttribute("aria-live", "polite");
document.body.append(toast);
let toastTimeout;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(
    () => toast.classList.remove("visible"),
    2600,
  );
}

function formatPrice(amount) {
  return `$${amount.toFixed(2)}`;
}

function renderCart() {
  const items = Array.from(cart.values());
  const itemCount = items.reduce((total, item) => total + item.quantity, 0);
  const subtotal = items.reduce(
    (total, item) => total + item.price * item.quantity,
    0,
  );
  const discount = discountApplied ? subtotal * 0.1 : 0;
  const deliveryFee = fulfillment === "delivery" && itemCount > 0 ? 5 : 0;

  cartCount.textContent = String(itemCount);
  cartSubtotal.textContent = formatPrice(subtotal);
  cartDiscount.textContent = `−${formatPrice(discount)}`;
  cartTotal.textContent = formatPrice(subtotal - discount + deliveryFee);
  discountRow.hidden = !discountApplied || subtotal === 0;
  deliveryRow.hidden = deliveryFee === 0;
  deliveryFeeDisplay.textContent = formatPrice(deliveryFee);
  submitOrderButton.disabled = itemCount === 0;
  cartItems.replaceChildren();

  if (items.length === 0) {
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "empty-cart";
    emptyMessage.textContent =
      "Your order is empty. Add something delicious from the menu.";
    cartItems.append(emptyMessage);
    return;
  }

  items.forEach((item) => {
    const row = document.createElement("div");
    row.className = "cart-item";

    const name = document.createElement("span");
    name.className = "cart-item-name";
    name.textContent =
      item.addons.length || item.note
        ? `${item.name}${item.addons.length ? ` · ${item.addons.join(", ")}` : ""}${item.note ? ` · Note: ${item.note}` : ""}`
        : item.name;

    const price = document.createElement("span");
    price.className = "cart-item-price";
    price.textContent = formatPrice(item.price * item.quantity);

    const controls = document.createElement("div");
    controls.className = "quantity-controls";

    const decrease = document.createElement("button");
    decrease.type = "button";
    decrease.dataset.action = "decrease";
    decrease.dataset.key = item.key;
    decrease.setAttribute("aria-label", `Remove one ${item.name}`);
    decrease.textContent = "−";

    const quantity = document.createElement("span");
    quantity.textContent = String(item.quantity);
    quantity.setAttribute("aria-label", "Quantity");

    const increase = document.createElement("button");
    increase.type = "button";
    increase.dataset.action = "increase";
    increase.dataset.key = item.key;
    increase.setAttribute("aria-label", `Add one ${item.name}`);
    increase.textContent = "+";

    controls.append(decrease, quantity, increase);
    row.append(name, price, controls);
    cartItems.append(row);
  });
}

function addCartItem(item) {
  const key =
    item.key ||
    `${item.name}|${(item.addons || []).join(",")}|${item.note || ""}`;
  const current = cart.get(key);
  cart.set(key, {
    ...item,
    key,
    addons: item.addons || [],
    note: item.note || "",
    quantity: current ? current.quantity + 1 : 1,
  });
  orderFeedback.textContent = "";
  renderCart();
  showToast("Added to your order");
}

function openDrawer() {
  returnFocus = document.activeElement;
  orderFeedback.textContent = "";
  drawerBackdrop.hidden = false;
  orderDrawer.classList.add("open");
  orderDrawer.setAttribute("aria-hidden", "false");
  document.body.classList.add("drawer-open");
  orderDrawer.querySelector(".drawer-close").focus();
}

function closeDrawer() {
  orderDrawer.classList.remove("open");
  orderDrawer.setAttribute("aria-hidden", "true");
  document.body.classList.remove("drawer-open");
  window.setTimeout(() => {
    if (!orderDrawer.classList.contains("open")) {
      drawerBackdrop.hidden = true;
    }
  }, 280);
  if (returnFocus instanceof HTMLElement) {
    returnFocus.focus();
  }
}

categoryTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    const category = tab.dataset.category;
    categoryTabs.forEach((item) => {
      const isActive = item === tab;
      item.classList.toggle("active", isActive);
      item.setAttribute("aria-pressed", String(isActive));
    });
    menuCards.forEach((card) => {
      card.hidden = category !== "All" && card.dataset.category !== category;
    });
  });
});

const dishDetails = {
  "Jollof Rice & Chicken": {
    ingredients:
      "Rice, tomatoes, peppers, onions, grilled chicken, house spices",
    portion: "One generous bowl",
    heat: "Medium · adjustable",
    allergens: "Ask staff about allergens and cross-contact",
  },
  "Garden Coconut Rice": {
    ingredients: "Rice, coconut, seasonal greens, herbs",
    portion: "One generous bowl",
    heat: "Mild",
    allergens: "Contains coconut; ask staff about cross-contact",
  },
  "Suya Steak Skewers": {
    ingredients: "Beef, suya spice, lime",
    portion: "3 skewers",
    heat: "Hot · suya spice",
    allergens: "Contains peanuts; ask staff about cross-contact",
  },
  "Honey-Lime Chicken": {
    ingredients: "Chicken, honey, lime, herbs",
    portion: "One serving",
    heat: "Mild",
    allergens: "Ask staff about allergens and cross-contact",
  },
  "Sweet Plantain": {
    ingredients: "Ripe plantain, cooking oil",
    portion: "One side",
    heat: "Mild",
    allergens: "Ask staff about allergens and cross-contact",
  },
  "Zobo Hibiscus Cooler": {
    ingredients: "Hibiscus, ginger, citrus",
    portion: "One chilled glass",
    heat: "No heat",
    allergens: "Ask staff about allergens and cross-contact",
  },
};

menuCards.forEach((card) => {
  const detailsButton = document.createElement("button");
  detailsButton.className = "dish-detail-trigger";
  detailsButton.type = "button";
  detailsButton.textContent = "View dish details";
  detailsButton.setAttribute(
    "aria-label",
    `View details and customize ${card.dataset.name}`,
  );
  card
    .querySelector(".food-card-content")
    .insertBefore(detailsButton, card.querySelector(".food-meta"));
  const image = card.querySelector("img");
  image.setAttribute("role", "button");
  image.setAttribute("tabindex", "0");
  image.setAttribute(
    "aria-label",
    `View details and customize ${card.dataset.name}`,
  );
  image.addEventListener("click", () => detailsButton.click());
  image.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      detailsButton.click();
    }
  });
  detailsButton.addEventListener("click", () => {
    const name = card.dataset.name;
    const info = dishDetails[name];
    selectedDish = {
      name,
      price: Number(card.dataset.price),
      description: card.querySelector(".food-card-content > p").textContent,
      image: card.querySelector("img").src,
      ...info,
    };
    document.querySelector("#dish-modal-title").textContent = name;
    document.querySelector("#dish-modal-description").textContent =
      selectedDish.description;
    document.querySelector("#dish-modal-image").src = selectedDish.image;
    document.querySelector("#dish-modal-image").alt =
      card.querySelector("img").alt;
    document.querySelector("#dish-ingredients").textContent = info.ingredients;
    document.querySelector("#dish-portion").textContent = info.portion;
    document.querySelector("#dish-heat").textContent = info.heat;
    document.querySelector("#dish-allergens").textContent = info.allergens;
    document.querySelector("#dish-customization-form").reset();
    document.querySelector("#dish-add-button").textContent =
      `Add to Order · ${formatPrice(selectedDish.price)}`;
    dishModal.showModal();
  });
});

document
  .querySelector(".dish-close")
  .addEventListener("click", () => dishModal.close());
dishModal.addEventListener("click", (event) => {
  if (event.target === dishModal) {
    dishModal.close();
  }
});

document
  .querySelectorAll('#dish-customization-form input[name="addon"]')
  .forEach((input) => {
    input.addEventListener("change", () => {
      if (!selectedDish) {
        return;
      }
      const addonsTotal = Array.from(
        document.querySelectorAll(
          '#dish-customization-form input[name="addon"]:checked',
        ),
      ).reduce((total, addon) => total + Number(addon.dataset.price), 0);
      document.querySelector("#dish-add-button").textContent =
        `Add to Order · ${formatPrice(selectedDish.price + addonsTotal)}`;
    });
  });

document
  .querySelector("#dish-customization-form")
  .addEventListener("submit", (event) => {
    event.preventDefault();
    if (!selectedDish) {
      return;
    }
    const form = event.currentTarget;
    const selectedAddons = Array.from(
      form.querySelectorAll('input[name="addon"]:checked'),
    );
    const addons = selectedAddons.map((input) => input.value);
    const price =
      selectedDish.price +
      selectedAddons.reduce(
        (total, input) => total + Number(input.dataset.price),
        0,
      );
    addCartItem({
      name: selectedDish.name,
      price,
      addons,
      note: form.elements.note.value.trim(),
    });
    dishModal.close();
  });

document.querySelector("#add-combo").addEventListener("click", () => {
  addCartItem({ name: "Zizou's Jollof Combo", price: 24 });
});

document.querySelectorAll(".fulfillment-option").forEach((button) => {
  button.addEventListener("click", () => {
    fulfillment = button.dataset.fulfillment;
    document.querySelectorAll(".fulfillment-option").forEach((option) => {
      const active = option === button;
      option.classList.toggle("active", active);
      option.setAttribute("aria-pressed", String(active));
    });
    fulfillmentEstimate.textContent =
      fulfillment === "delivery"
        ? "Estimated delivery in about 35–50 minutes · $5 fee"
        : "Ready for pickup in about 20–30 minutes";
    renderCart();
  });
});

promoForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const code = promoForm.elements.code.value.trim().toUpperCase();
  discountApplied = code === "ZIZOU10";
  promoFeedback.textContent = discountApplied
    ? "ZIZOU10 applied — 10% off your food subtotal."
    : "That code isn't valid. Try ZIZOU10.";
  promoFeedback.classList.toggle("success", discountApplied);
  renderCart();
});

document.querySelectorAll(".order-now").forEach((button) => {
  button.addEventListener("click", openDrawer);
});

document.querySelectorAll(".add-to-order").forEach((button) => {
  button.addEventListener("click", () => {
    const card = button.closest(".food-card");
    addCartItem({
      name: card.dataset.name,
      price: Number(card.dataset.price),
    });
    button.textContent = "Added!";
    window.setTimeout(() => {
      button.textContent = "Add to Order";
    }, 900);
  });
});

cartItems.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) {
    return;
  }

  const item = cart.get(button.dataset.key);
  if (!item) {
    return;
  }

  if (button.dataset.action === "increase") {
    item.quantity += 1;
  } else {
    item.quantity -= 1;
    if (item.quantity <= 0) {
      cart.delete(item.key);
    }
  }
  orderFeedback.textContent = "";
  renderCart();
});

orderDrawer
  .querySelector(".drawer-close")
  .addEventListener("click", closeDrawer);
drawerBackdrop.addEventListener("click", closeDrawer);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && orderDrawer.classList.contains("open")) {
    closeDrawer();
  }
});

submitOrderButton.addEventListener("click", () => {
  if (cart.size === 0) {
    return;
  }

  cart.clear();
  discountApplied = false;
  promoForm.reset();
  promoFeedback.textContent = "";
  renderCart();
  orderFeedback.textContent = `Sample ${fulfillment} order placed! Thanks for choosing Zizou's Kitchen.`;
  showToast("Sample order placed — thank you!");
});

const reviewForm = document.querySelector("#review-form");
const reviewsList = document.querySelector("#reviews-list");
const reviewsEmpty = document.querySelector("#reviews-empty");
const reviewAuthPrompt = document.querySelector("#review-auth-prompt");
const reviewAuthMessage = document.querySelector("#review-auth-message");
const reviewSignInButton = document.querySelector("#review-signin-button");

function createReviewCard(review) {
  const card = document.createElement("article");
  card.className = "review-card";

  const stars = document.createElement("div");
  stars.className = "stars";
  stars.setAttribute("aria-label", `${review.rating} out of 5 stars`);
  stars.textContent =
    "★".repeat(review.rating) + "☆".repeat(5 - review.rating);

  const quote = document.createElement("blockquote");
  quote.textContent = `“${review.review}”`;

  const dishMention = document.createElement("p");
  dishMention.className = "review-dish";
  dishMention.textContent = `Loved: ${review.dish}`;

  const author = document.createElement("p");
  author.className = "review-author";
  author.textContent = review.name;

  card.append(stars, quote, dishMention, author);
  return card;
}

function renderReviews(reviews) {
  reviewsList.replaceChildren(...reviews.map(createReviewCard));
  updateReviewsEmptyMessage();
  reviewsEmpty.hidden = reviews.length > 0;
}

function updateReviewsEmptyMessage() {
  reviewsEmpty.textContent = currentUser
    ? "No reviews yet. Be the first to share yours."
    : "No reviews yet. Sign in to be the first to share yours.";
}

async function loadReviews() {
  try {
    const data = await accountApi("/api/reviews", "GET");
    renderReviews(data.reviews);
  } catch (error) {
    console.error("Could not load reviews:", error);
    reviewsList.replaceChildren();
    reviewsEmpty.textContent = "Reviews could not be loaded. Please try again.";
    reviewsEmpty.hidden = false;
  }
}

reviewForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const feedback = document.querySelector("#review-feedback");
  if (!currentUser) {
    feedback.textContent = "Sign in before posting a review.";
    return;
  }

  const submitButton = form.querySelector('[type="submit"]');
  const formData = new FormData(form);
  submitButton.disabled = true;
  feedback.textContent = "";

  try {
    const data = await accountApi("/api/reviews", "POST", {
      dish: formData.get("dish").trim(),
      rating: Number(formData.get("rating")),
      review: formData.get("review").trim(),
    });
    reviewsList.prepend(createReviewCard(data.review));
    reviewsEmpty.hidden = true;
    form.reset();
    feedback.textContent = "Your review has been posted.";
    showToast("Your review has been posted.");
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

const loginModal = document.querySelector("#login-modal");
const loginTabs = Array.from(document.querySelectorAll(".login-tab"));
const loginTabsContainer = document.querySelector(".login-tabs");
const loginForms = Array.from(document.querySelectorAll(".login-form"));
const loginTrigger = document.querySelector(".login-trigger");
const accountStatus = document.querySelector("#account-status");
const signoutButton = document.querySelector("#signout-button");
const loginModalTitle = document.querySelector("#login-modal-title");
const forgotPasswordForm = document.querySelector("#forgot-password-panel");
const resetPasswordForm = document.querySelector("#reset-password-panel");
const resetPasswordStatus = document.querySelector("#password-reset-status");
let accountServiceReady = false;
let currentUser = null;

function setLoginPanel(panelId) {
  loginForms.forEach((form) => {
    form.hidden = form.id !== panelId;
  });
  const isAccountPanel =
    panelId === "signin-panel" || panelId === "signup-panel";
  loginTabsContainer.hidden = !isAccountPanel;
  loginModalTitle.textContent = isAccountPanel
    ? "Your account"
    : "Reset your password";
}

function setSignedInUser(user) {
  currentUser = user;
  updateReviewsEmptyMessage();
  const signInCount = user ? user.signInCount : 0;
  const signInLabel = signInCount === 1 ? "sign-in" : "sign-ins";
  loginTrigger.textContent = user ? `Hi, ${user.name}` : "Login";
  loginTabs.forEach((tab) => {
    tab.hidden = Boolean(user);
  });
  loginTabsContainer.hidden = Boolean(user);
  loginForms.forEach((form) => {
    form.hidden = Boolean(user) || form.id !== "signin-panel";
  });
  accountStatus.hidden = !user;
  accountStatus.textContent = user
    ? `Signed in as ${user.email}. ${signInCount} ${signInLabel} recorded.`
    : "";
  signoutButton.hidden = !user;
  reviewForm.hidden = !user;
  reviewAuthPrompt.hidden = Boolean(user);
  reviewAuthMessage.textContent = accountServiceReady
    ? "Sign in to post a review."
    : "Checking your sign-in status...";
  reviewSignInButton.disabled = !accountServiceReady;
}

async function accountApi(path, method, data) {
  const options = { method };
  if (data) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(data);
  }

  const response = await fetch(path, options);
  const responseData = await response.json();
  if (!response.ok) {
    throw new Error(responseData.error || "Account request failed.");
  }
  return responseData;
}

forgotPasswordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const feedback = form.querySelector(".form-feedback");
  const submitButton = form.querySelector('[type="submit"]');
  const email = new FormData(form).get("email").trim().toLowerCase();
  submitButton.disabled = true;
  feedback.textContent = "";

  try {
    const data = await accountApi("/api/password-reset/request", "POST", {
      email,
    });
    resetPasswordForm.elements.email.value = email;
    resetPasswordStatus.textContent = data.resetCode
      ? `${data.message} Local testing code: ${data.resetCode}`
      : data.message;
    resetPasswordForm.querySelector(".form-feedback").textContent = "";
    setLoginPanel("reset-password-panel");
    resetPasswordForm.elements.code.focus();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

resetPasswordForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const feedback = form.querySelector(".form-feedback");
  const submitButton = form.querySelector('[type="submit"]');
  const formData = new FormData(form);
  const password = formData.get("password");
  if (password !== formData.get("confirm-password")) {
    feedback.textContent = "The passwords do not match.";
    return;
  }

  submitButton.disabled = true;
  feedback.textContent = "";
  try {
    const data = await accountApi("/api/password-reset/confirm", "POST", {
      email: formData.get("email"),
      code: formData.get("code").trim(),
      password,
    });
    const email = formData.get("email");
    form.reset();
    forgotPasswordForm.reset();
    setLoginPanel("signin-panel");
    document.querySelector('#signin-panel input[name="email"]').value = email;
    document.querySelector("#signin-panel .form-feedback").textContent =
      data.message;
    document.querySelector('#signin-panel input[name="password"]').focus();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});

async function initializeAccountService() {
  try {
    const data = await accountApi("/api/me", "GET");
    accountServiceReady = true;
    setSignedInUser(data.user);
    loginForms.forEach((form) => {
      form.querySelector('[type="submit"]').disabled = false;
    });
  } catch (error) {
    console.error("Could not connect to the account service:", error);
    accountStatus.hidden = false;
    accountStatus.textContent =
      "Account service unavailable. Start the Python server and try again.";
    reviewAuthMessage.textContent =
      "Sign-in service unavailable. Please try again later.";
    reviewSignInButton.disabled = true;
    loginForms.forEach((form) => {
      form.querySelector('[type="submit"]').disabled = true;
    });
  }
}

initializeAccountService();
loadReviews();

if (new URLSearchParams(window.location.search).get("verified") === "1") {
  showToast("Email verified. You can now sign in.");
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.hash}`,
  );
}

loginTrigger.addEventListener("click", () => {
  loginModal.showModal();
  const focusTarget = accountServiceReady && !signoutButton.hidden
    ? signoutButton
    : loginModal.querySelector(".login-form:not([hidden]) input");
  focusTarget.focus();
});

reviewSignInButton.addEventListener("click", () => loginTrigger.click());
document
  .querySelector("#forgot-password-trigger")
  .addEventListener("click", () => setLoginPanel("forgot-password-panel"));
document.querySelectorAll("[data-auth-panel]").forEach((button) => {
  button.addEventListener("click", () =>
    setLoginPanel(button.dataset.authPanel),
  );
});

document.querySelector(".login-close").addEventListener("click", () => {
  loginModal.close();
});

loginModal.addEventListener("click", (event) => {
  if (event.target === loginModal) {
    loginModal.close();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && loginModal.open) {
    event.preventDefault();
    loginModal.close();
  }
});

loginTabs.forEach((tab, index) => {
  tab.addEventListener("click", () => {
    loginTabs.forEach((item, itemIndex) => {
      const isActive = itemIndex === index;
      item.classList.toggle("active", isActive);
      item.setAttribute("aria-selected", String(isActive));
    });
    setLoginPanel(index === 0 ? "signin-panel" : "signup-panel");
  });

  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    const nextIndex =
      (index + (event.key === "ArrowRight" ? 1 : loginTabs.length - 1)) %
      loginTabs.length;
    loginTabs[nextIndex].focus();
    loginTabs[nextIndex].click();
  });
});

document.querySelectorAll(".password-toggle").forEach((toggle) => {
  const passwordInput = toggle.parentElement.querySelector("input");
  const form = toggle.closest("form");

  toggle.addEventListener("click", () => {
    const isVisible = passwordInput.type === "text";
    passwordInput.type = isVisible ? "password" : "text";
    toggle.textContent = isVisible ? "Show" : "Hide";
    toggle.setAttribute(
      "aria-label",
      isVisible ? "Show password" : "Hide password",
    );
    toggle.setAttribute("aria-pressed", String(!isVisible));
  });

  form.addEventListener("reset", () => {
    passwordInput.type = "password";
    toggle.textContent = "Show";
    toggle.setAttribute("aria-label", "Show password");
    toggle.setAttribute("aria-pressed", "false");
  });
});

loginForms
  .filter((form) => form.id === "signin-panel" || form.id === "signup-panel")
  .forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const message = form.querySelector(".form-feedback");
    if (!accountServiceReady) {
      message.textContent =
        "Account service unavailable. Start the Python server and try again.";
      return;
    }

    const submitButton = form.querySelector('[type="submit"]');
    const formData = new FormData(form);
    const requestData = {
      email: formData.get("email").trim().toLowerCase(),
      password: formData.get("password"),
    };
    submitButton.disabled = true;
    message.textContent = "";

    try {
      if (form.id === "signup-panel") {
        const data = await accountApi("/api/sign-up", "POST", {
          ...requestData,
          name: formData.get("name").trim(),
        });
        form.reset();
        message.textContent = data.message;
        if (data.verificationUrl) {
          const verificationLink = document.createElement("a");
          verificationLink.href = data.verificationUrl;
          verificationLink.textContent = "Verify your email address";
          message.append(document.createTextNode(" "), verificationLink);
          showToast("Open the verification link to finish creating your account.");
        } else {
          showToast("If registration can proceed, a verification link will be sent.");
        }
        return;
      }

      const data = await accountApi("/api/sign-in", "POST", requestData);
      form.reset();
      setSignedInUser(data.user);
      loginModal.close();
      showToast(`Welcome back, ${data.user.name}!`);
    } catch (error) {
      console.error("Account request failed:", error);
      message.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });
  });

signoutButton.addEventListener("click", () => {
  signoutButton.disabled = true;
  accountApi("/api/sign-out", "POST")
    .then(() => {
      setSignedInUser(null);
      loginTabs[0].click();
      loginForms[0].querySelector("input").focus();
      showToast("You've been signed out.");
    })
    .catch((error) => {
      console.error("Could not sign out:", error);
      accountStatus.textContent =
        "Sign-out failed. Please check the account service and try again.";
    })
    .finally(() => {
      signoutButton.disabled = false;
    });
});

const bookingForm = document.querySelector("#booking-form");
const bookingDate = bookingForm.elements.date;

function setBookingDateMinimum() {
  const today = new Date();
  bookingDate.min = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
}

setBookingDateMinimum();

bookingForm.addEventListener("submit", (event) => {
  event.preventDefault();
  document.querySelector("#booking-feedback").textContent =
    "Demo only — no request was sent. Please call or WhatsApp us to arrange your visit.";
  bookingForm.reset();
  setBookingDateMinimum();
  showToast("Thanks — your request is ready to confirm by phone.");
});

const revealElements = document.querySelectorAll(
  ".food-card, .pack-card, .review-card, .gallery-grid img, .faq-item, .contact-card",
);
if (
  "IntersectionObserver" in window &&
  !window.matchMedia("(prefers-reduced-motion: reduce)").matches
) {
  const revealObserver = new IntersectionObserver(
    (entries, observer) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12 },
  );
  revealElements.forEach((element) => {
    element.classList.add("reveal");
    revealObserver.observe(element);
  });
} else {
  revealElements.forEach((element) => element.classList.add("is-visible"));
}

const trackedSections = ["menu", "reviews", "contact"].map((id) =>
  document.getElementById(id),
);
const sectionLinks = Array.from(
  document.querySelectorAll(".nav-links a"),
).filter((link) =>
  trackedSections.some((section) => section.id === link.hash.slice(1)),
);
if ("IntersectionObserver" in window) {
  const navObserver = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!visible) {
        return;
      }
      sectionLinks.forEach((link) => {
        const active = link.hash === `#${visible.target.id}`;
        link.classList.toggle("active", active);
        if (active) {
          link.setAttribute("aria-current", "location");
        } else {
          link.removeAttribute("aria-current");
        }
      });
    },
    { rootMargin: "-25% 0px -60% 0px", threshold: [0, 0.2, 0.5] },
  );
  trackedSections.forEach((section) => navObserver.observe(section));
}

renderCart();
