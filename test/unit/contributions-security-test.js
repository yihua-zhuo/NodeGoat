"use strict";

const assert = require("assert");
const crypto = require("crypto");
const test = require("mocha");
const ContributionsHandler = require("../../app/routes/contributions");

function createFixture() {
    // Match the ordinary user seeded for the existing contribution tests.
    const user = {
        _id: 2,
        userName: "user1",
        firstName: "John",
        lastName: "Doe"
    };
    const fixture = {
        userId: user._id,
        saved: null
    };
    // Substitute only the database boundary; keep the real handler and DAOs.
    const collections = {
        users: {
            findOne: function(query, callback) {
                callback(null, query._id === user._id ? user : null);
            }
        },
        contributions: {
            update: function(query, document, options, callback) {
                fixture.saved = Object.assign({}, document);
                callback(null);
            }
        }
    };
    fixture.handler = new ContributionsHandler({
        collection: function(name) {
            return collections[name];
        }
    });
    return fixture;
}

function submit(fixture, body) {
    return new Promise(function(resolve) {
        function complete() {
            resolve(null);
        }

        const response = {
            render: complete,
            send: complete,
            json: complete,
            end: complete,
            redirect: complete,
            sendStatus: complete,
            status: function() {
                return this;
            }
        };
        // The route's authentication middleware supplies this session field.
        const request = {
            session: {
                userId: fixture.userId
            },
            body: body
        };

        try {
            fixture.handler.handleContributionsUpdate(request, response, function(error) {
                resolve(error || null);
            });
        } catch (error) {
            // Express also treats a synchronous validation exception as a rejection.
            resolve(error);
        }
    });
}

test.describe("Contribution update JavaScript injection regression", function() {
    ["preTax", "afterTax", "roth"].forEach(function(field) {
        test.it("Should treat " + field + " as data without executing JavaScript", function() {
            const fixture = createFixture();
            const body = {
                preTax: "2",
                afterTax: "2",
                roth: "2"
            };

            return submit(fixture, body).then(function(error) {
                assert.ifError(error);
                assert.deepStrictEqual(fixture.saved, {
                    userId: fixture.userId,
                    preTax: 2,
                    afterTax: 2,
                    roth: 2
                }, "Ordinary contribution percentages must still be saved");

                const marker = "__contributionMarker_" + crypto.randomBytes(8).toString("hex");
                body[field] = "(global[" + JSON.stringify(marker) + "] = true, 2)";

                return submit(fixture, body).then(function() {
                    try {
                        assert.strictEqual(global[marker], undefined,
                            "Contribution inputs must not execute JavaScript: " + field);
                    } finally {
                        delete global[marker];
                    }
                });
            });
        });
    });
});
