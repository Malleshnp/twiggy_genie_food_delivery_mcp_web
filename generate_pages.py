
from pathlib import Path

root = Path(__file__).resolve().parent

# HTML header with CSS
HEAD = """<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{title} | Twiggy Genie</title>
    <meta name="description" content="{desc}">

    <link rel="stylesheet" href="{p}style.css">
    <link rel="stylesheet" href="{p}css/components.css">
    <link rel="stylesheet" href="{p}css/dashboard.css">
    <link rel="stylesheet" href="{p}css/responsive.css">
</head>
<body>
"""

# JavaScript files
SCRIPTS = """
<script defer src="{p}js/config.js"></script>
<script defer src="{p}js/api.js"></script>
<script defer src="{p}js/auth.js"></script>
<script defer src="{p}js/app.js"></script>
{extra}
</body>
</html>

"""

# Page generator function
def page(title, desc, depth, body, extra_scripts, root_dir=''):
    p = '../' * depth

    extra = '\n  '.join(
        f'<script defer src="{p}js/{s}.js"></script>'
        for s in extra_scripts
    )

    return HEAD.format(
        title=title,
        desc=desc,
        p=p
    ) + body + SCRIPTS.format(
        r=root_dir,
        p=p,
        extra=extra
    )


# Signup page
signup_body = """
<main class="page">
    <div class="container auth-wrap">
        <div class="card auth-card">
            <h1>Create your account</h1>
            <p class="muted">Join Twiggy Genie — it takes less than a minute.</p>

            <form id="signupForm" novalidate>
                <div class="field">
                    <label>Full name</label>
                    <input id="signupName" type="text" placeholder="Full name" required>
                    <small class="field-error"></small>
                </div>

                <div class="field">
                    <label>Email</label>
                    <input id="signupEmail" type="email" placeholder="Email" required>
                    <small class="field-error"></small>
                </div>

                <div class="field">
                    <label>Mobile number</label>
                    <input id="signupPhone" type="tel" placeholder="Mobile number" required>
                    <small class="field-error"></small>
                </div>

                <div class="field">
                    <label>Password</label>
                    <input id="signupPassword" type="password" placeholder="Password" required>
                    <small class="field-error"></small>
                </div>

                <label>
                    <input type="checkbox" id="terms" required>
                    I agree to the Terms and Conditions.
                </label>

                <button type="submit" class="btn btn-primary btn-block" id="signupBtn">
                    Create account
                </button>
            </form>

            <div class="auth-alt">
                Already have an account?
                <a href="login.html">Log in</a>
            </div>
        </div>
    </div>
</main>
"""

# Generate signup page
pages_dir = root / "pages"
pages_dir.mkdir(exist_ok=True)

output = page(
    "Sign up",
    "Create a Twiggy Genie account to order food online.",
    1,
    signup_body,
    []
)

(pages_dir / "signup.html").write_text(output, encoding="utf-8")


# Login page
login_body = """
<main class="page">
    <div class="container auth-wrap">
        <div class="card auth-card">

            <h1>Welcome Back!</h1>
            <p class="muted">Log in to your Twiggy Genie account.</p>

            <form id="loginForm" novalidate>

                <div class="field">
                    <label for="loginEmail">Email</label>
                    <input
                        id="loginEmail"
                        type="email"
                        placeholder="Enter your email"
                        required>
                    <small class="field-error"></small>
                </div>

                <div class="field">
                    <label for="loginPassword">Password</label>
                    <input
                        id="loginPassword"
                        type="password"
                        placeholder="Enter your password"
                        required>
                    <small class="field-error"></small>
                </div>

                <button
                    type="submit"
                    class="btn btn-primary btn-block"
                    id="loginBtn">
                    Log in
                </button>

            </form>

            <div class="auth-alt">
                Don't have an account?
                <a href="signup.html"><strong>Sign up</strong></a>
            </div>

        </div>
    </div>
</main>
"""

login_html = page(
    "Login",
    "Log in to your Twiggy Genie account.",
    1,
    login_body,
    []
)

(pages_dir / "login.html").write_text(
    login_html,
    encoding="utf-8"
)


# ---------- Restaurants page ----------

restaurants_body = """
<main class="page" style="padding-top:1.5rem">

    <div class="container toolbar">

        <div class="search-box">
            <input
                id="searchInput"
                type="search"
                placeholder="Search restaurants or cuisines..."
                aria-label="Search restaurants"
                autocomplete="off">
        </div>

        <div class="toolbar-right">

            <label class="switch-row">
                <span>Open now</span>
                <span class="switch">
                    <input type="checkbox" id="openToggle">
                    <span class="slider"></span>
                </span>
            </label>

            <label class="switch-row">
                <span>Veg</span>
                <span class="switch">
                    <input type="checkbox" id="vegToggle">
                    <span class="slider"></span>
                </span>
            </label>

            <select id="sortSelect">
                <option value="popular">Sort: Popularity</option>
                <option value="rating">Rating: high to low</option>
                <option value="time">Delivery time</option>
                <option value="cost-asc">Cost: low to high</option>
                <option value="cost-desc">Cost: high to low</option>
            </select>

        </div>
    </div>

    <div class="container" style="margin-top:1rem">

        <div
            class="chip-row"
            id="cuisineChips"
            role="tablist"
            aria-label="Filter by cuisine">
        </div>

        <p class="muted" id="resultCount" aria-live="polite">
            Loading...
        </p>

        <div
            class="r-grid"
            id="restGrid"
            style="margin-top:.75rem">
        </div>

    </div>

</main>
"""

restaurants_html = page(
    "Restaurants",
    "Order food online from top restaurants near you.",
    1,
    restaurants_body,
    ["restaurants"]
)

(pages_dir / "restaurants.html").write_text(
    restaurants_html,
    encoding="utf-8"
)



# ---------- CART PAGE ----------

cart_body = """
<main class="page">
    <div class="container">
        <div class="page-head">
            <h1>Your cart</h1>
        </div>
        <div id="cartRoot"></div>
    </div>
</main>
"""

cart_html = page(
    "Cart",
    "Review your Twiggy Genie cart and checkout.",
    1,
    cart_body,
    ["cart"]
)

(pages_dir / "cart.html").write_text(
    cart_html,
    encoding="utf-8"
)


# ---------- RESTAURANT DETAILS PAGE ----------

details_body = """
<main class="page" style="padding-top:0">
    <div id="rdRoot">
        <div class="rd-banner" style="height:220px;background:#eee"></div>

        <div class="container" style="padding:1.5rem 0">
            <div class="sk sk-line w40"></div>
            <div class="sk sk-line w70"></div>
            <div class="sk sk-line w50"></div>
        </div>
    </div>
</main>
"""

details_html = page(
    "Restaurant",
    "View menu, photos and reviews. Order online.",
    1,
    details_body,
    ["restaurant-details"]
)

(pages_dir / "restaurant-details.html").write_text(
    details_html,
    encoding="utf-8"
)

print("Twiggy Genie pages generated successfully!")
