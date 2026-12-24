---
name: name-option-bindings-maybe
subject: Local variable bindings and parameters holding a value of type Option.
requirement: Prefix a named Option value with maybe and its domain name, such as
  maybeSlide. Once matched, name the present value slide. Do not apply this
  prefix to ordinary optional properties or rename externally defined fields.
applicability: Applies to local bindings and function parameters, not to object,
  record, or schema field names or to functions that return an Option.
purpose: A reader can tell which value still needs its absence handled.
---
