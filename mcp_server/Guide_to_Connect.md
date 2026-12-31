# Connecting Twiggy Genie MCP with Claude Desktop

Follow these steps to connect the deployed Twiggy Genie MCP server to Claude Desktop.

## Step 1: Open Claude Desktop

Launch Claude Desktop on your computer.

Navigate to **Settings → Connectors** (or the MCP server connection option available in your Claude Desktop version).

![Step 1 - Claude Desktop settings](./screenshots/Twiggy_genie_mcp_connect_1.png)

## Step 2: Add the remote MCP server

Select the option to add a remote MCP server.

Enter the following MCP endpoint:

```text
https://twiggy-genie-food-delivery-mcp.onrender.com/mcp
```

Save the server configuration.

![Step 2 - Add MCP Server](./screenshots/Twiggy_genie_mcp_connect_2.png)

## Step 3: Start OAuth authentication

After adding the server, Claude Desktop initiates the OAuth authentication process and redirects you to the Twiggy Genie login page.

![Step 3 - OAuth authentication](./screenshots/Twiggy_genie_mcp_connect_3.png)

## Step 4: Log in to Twiggy Genie

Enter your registered Twiggy Genie account credentials:

- Email address
- Password

Click **Login** to authenticate.

![Step 4 - Twiggy Genie login](./screenshots/Twiggy_genie_mcp_connect_4.png)

## Step 5: Authorize the connection

After successful login, the Twiggy Genie authorization page appears.

Review the requested access permissions and click **Authorize** to allow Claude Desktop to connect to the MCP server.

![Step 5 - Authorize connection](./screenshots/Twiggy_genie_mcp_connect_5.png)

## Step 6: Complete the connection

After authorization, Claude Desktop completes the OAuth token exchange and establishes the MCP connection.

Return to Claude Desktop and verify that Twiggy Genie appears as a connected integration.

![Step 6 - Connected Twiggy Genie MCP server](./screenshots/Twiggy_genie_mcp_connect_6.png)

## Step 7: Test MCP tools

Open a new Claude conversation and test the available Twiggy Genie tools.

**List restaurants**

```text
Show me the available restaurants.
```

**View a restaurant menu**

```text
Show me the menu for a restaurant.
```

**View the cart**

```text
Show my current cart.
```

**Add an item to the cart**

```text
Add two Paneer Tikka items to my cart.
```

Verify that Claude invokes the appropriate MCP tools and returns responses from the Twiggy Genie backend.

![Step 7 - MCP tool testing](./screenshots/Twiggy_genie_mcp_connect_7.png)

## Final Verification

The connection is successful when:

- Twiggy Genie appears as connected in Claude Desktop.
- OAuth authentication completes successfully.
- MCP tools are discovered.
- Claude can invoke the tools.
- Tool responses are received from the Twiggy Genie backend.