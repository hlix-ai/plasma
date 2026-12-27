# Getting Started

Plasma requires **Blood 0.0.24+**.

## 1. Create a workspace dependency

In your `package.blood`:

```blood
Package {
    name: "my_api"
    entry: "my_api.main"
    caps: [.Stdio]
    deps: [Dep { name: "plasma", source: .Path { path: "../plasma/packages/core" }, caps: [] }]
}
```

## 2. Define a route, schema, and handler

Implement `plasma.Schema` on your request/response structs alongside `@derive(std.Json)`, register routes on `plasma.Router`, and implement a `layer` for `plasma.Handler`.

See `examples/hello-api` for a minimal runnable example and `examples/crud-todo-openapi` for a complete authenticated CRUD API.

## 3. Test offline with `TestClient`

```sh
blood check
blood lint examples/hello-api
blood test examples/hello-api
blood run examples/hello-api
```
