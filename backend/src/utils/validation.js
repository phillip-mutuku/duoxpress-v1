const Joi = require('joi');

const validateInput = (data, rules) => {
  const schema = buildSchema(rules);
  const { error, value } = schema.validate(data, {
    abortEarly: false,
    stripUnknown: true,
    convert: true
  });

  if (error) {
    const errors = error.details.map(detail => ({
      field: detail.path.join('.'),
      message: detail.message.replace(/"/g, ''),
      value: detail.context.value
    }));

    return {
      isValid: false,
      errors,
      data: null
    };
  }

  return {
    isValid: true,
    errors: [],
    data: value
  };
};

const buildSchema = (rules) => {
  const schemaObject = {};

  for (const [field, ruleString] of Object.entries(rules)) {
    let schema = Joi.any();
    const rulesList = ruleString.split('|');

    for (const rule of rulesList) {
      if (rule === 'required') {
        schema = schema.required();
      } else if (rule === 'string') {
        schema = Joi.string();
      } else if (rule === 'integer') {
        schema = Joi.number().integer();
      } else if (rule === 'numeric') {
        schema = Joi.number();
      } else if (rule === 'boolean') {
        schema = Joi.boolean();
      } else if (rule === 'email') {
        schema = Joi.string().email();
      } else if (rule === 'date') {
        schema = Joi.date();
      } else if (rule === 'url') {
        schema = Joi.string().uri();
      } else if (rule.startsWith('min:')) {
        const value = parseInt(rule.split(':')[1]);
        schema = schema.min(value);
      } else if (rule.startsWith('max:')) {
        const value = parseInt(rule.split(':')[1]);
        schema = schema.max(value);
      } else if (rule.startsWith('in:')) {
        const values = rule.split(':')[1].split(',');
        schema = schema.valid(...values);
      }
    }

    if (field.includes('.')) {
      const keys = field.split('.');
      let current = schemaObject;
      
      for (let i = 0; i < keys.length - 1; i++) {
        if (!current[keys[i]]) {
          current[keys[i]] = {};
        }
        current = current[keys[i]];
      }
      
      current[keys[keys.length - 1]] = schema;
    } else {
      schemaObject[field] = schema;
    }
  }

  return Joi.object(schemaObject);
};

module.exports = {
  validateInput,
  buildSchema
};