"use strict";

const assert = require("assert");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const querystring = require("querystring");
const test = require("mocha");
const express = require("express");
const bodyParser = require("body-parser");
const session = require("express-session");
const consolidate = require("consolidate");
const routes = require("../../app/routes");

// The exported routes accept a connected database client. Keep that boundary
// in memory while using the real login, session, handlers and templates.
function databaseFixture(user) {
    const documents = {
        users: [user]
    };

    function matches(document, query) {
        return Object.keys(query).every(key => document[key] === query[key]);
    }

    return {
        documents,
        collection: function(name) {
            const rows = documents[name] || (documents[name] = []);
            return {
                findOne: function(query, callback) {
                    const document = rows.find(row => matches(row, query));
                    callback(null, document ? Object.assign({}, document) : null);
                },
                update: function(query, document, options, callback) {
                    if (typeof options === "function") callback = options;
                    const index = rows.findIndex(row => matches(row, query));
                    const saved = Object.assign({}, document);
                    if (index === -1) rows.push(saved);
                    else rows[index] = saved;
                    callback(null, {
                        result: { ok: 1, n: 1 }
                    });
                }
            };
        }
    };
}

function post(server, route, values, cookie) {
    return new Promise((resolve, reject) => {
        const body = querystring.stringify(values);
        const headers = {
            "Content-Type": "application/x-www-form-urlencoded",
            "Content-Length": Buffer.byteLength(body)
        };
        if (cookie) headers.Cookie = cookie;

        const request = http.request({
            hostname: "127.0.0.1",
            port: server.address().port,
            method: "POST",
            path: route,
            headers,
            agent: false
        }, response => {
            response.on("error", reject);
            response.resume();
            response.on("end", () => resolve({
                status: response.statusCode,
                headers: response.headers
            }));
        });
        request.on("error", reject);
        request.setTimeout(2000, () => request.destroy(new Error("Local test request timed out")));
        request.end(body);
    });
}

test.describe("Contribution input JavaScript regression", function() {
    this.timeout(5000);

    let server;
    let db;
    let user;
    let marker;

    test.beforeEach(async function() {
        marker = "contributionEvaluation" + crypto.randomBytes(8).toString("hex");
        global[marker] = 0;
        user = {
            _id: 1,
            userName: "contribution-user",
            firstName: "Contribution",
            lastName: "User",
            password: crypto.randomBytes(12).toString("hex")
        };
        db = databaseFixture(user);

        const app = express();
        app.use(bodyParser.json());
        app.use(bodyParser.urlencoded({ extended: false }));
        app.use(session({
            secret: crypto.randomBytes(32).toString("hex"),
            saveUninitialized: true,
            resave: true
        }));
        app.engine(".html", consolidate.swig);
        app.set("view engine", "html");
        app.set("views", path.resolve(__dirname, "../../app/views"));
        routes(app, db);

        server = http.createServer(app);
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
    });

    test.afterEach(function(done) {
        delete global[marker];
        if (server && server.listening) return server.close(done);
        done();
    });

    ["preTax", "afterTax", "roth"].forEach(field => {
        test.it("does not execute JavaScript submitted as " + field, async function() {
            const login = await post(server, "/login", {
                userName: user.userName,
                password: user.password
            });
            assert.strictEqual(login.status, 302, "The fixture user must be able to log in");
            assert.strictEqual(login.headers.location, "/dashboard", "Login must reach the user dashboard");
            assert.ok(login.headers["set-cookie"], "Login must establish a real session");
            const cookie = login.headers["set-cookie"].map(value => value.split(";")[0]).join("; ");

            const ordinary = { preTax: "1", afterTax: "1", roth: "1" };
            const control = await post(server, "/contributions", ordinary, cookie);
            assert.strictEqual(control.status, 200, "An authenticated numeric update must succeed");
            const saved = db.documents.contributions.find(document => document.userId === user._id);
            assert.deepStrictEqual(saved && [saved.preTax, saved.afterTax, saved.roth], [1, 1, 1],
                "Ordinary contribution percentages must still be saved");

            // This expression only changes a test-owned, in-process marker.
            const submitted = Object.assign({}, ordinary);
            submitted[field] = "global[" + JSON.stringify(marker) + "] = 1";
            await post(server, "/contributions", submitted, cookie);

            assert.strictEqual(global[marker], 0,
                field + " contribution input must not execute JavaScript");
        });
    });
});
