const mysql = require('mysql2/promise');

// Test different connection configurations
const configs = [
    {
        name: 'Original Config',
        config: {
            host: '217.199.148.232',
            user: 'sakazide_wp148',
            password: '(S21SpM9Y]',
            database: 'sakazide_wp148',
            port: 3307,
            timeout: 30000,
        }
    },
    {
        name: 'Alternative Port',
        config: {
            host: 'new-rs10.rcnoc.com',
            user: 'sakazide_wp148',
            password: '(S21SpM9Y]',
            database: 'sakazide_wp148',
            port: 3307,
            timeout: 30000,
        }
    },
    {
        name: 'Localhost Config',
        config: {
            host: 'localhost',
            user: 'sakazide_wp148',
            password: '(S21SpM9Y]',
            database: 'sakazide_wp148',
            port: 3307,
            timeout: 30000,
        }
    }
];


async function testConnection(name, config) {
    console.log(`\n🧪 Testing ${name}...`);
    console.log(`   Host: ${config.host}:${config.port}`);
    
    try {
        const connection = await mysql.createConnection(config);
        console.log(`✅ ${name}: Connection successful!`);
        
        // Test a simple query
        const [rows] = await connection.execute('SELECT 1 as test');
        console.log(`✅ ${name}: Query test successful!`);
        
        await connection.end();
        return true;
    } catch (error) {
        console.log(`❌ ${name}: ${error.code} - ${error.message}`);
        return false;
    }
}

async function main() {
    console.log('🔍 Testing database connections...\n');
    
    let successfulConfig = null;
    
    for (const {name, config} of configs) {
        const success = await testConnection(name, config);
        if (success && !successfulConfig) {
            successfulConfig = {name, config};
        }
    }
    
    if (successfulConfig) {
        console.log(`\n🎉 Found working configuration: ${successfulConfig.name}`);
        console.log('Use this configuration in your migration script:');
        console.log(JSON.stringify(successfulConfig.config, null, 2));
    } else {
        console.log('\n❌ All connection attempts failed.');
        console.log('\n🔧 Next steps:');
        console.log('1. Contact your hosting provider about remote MySQL access');
        console.log('2. Check if your IP is whitelisted in cPanel');
        console.log('3. Verify your database credentials in cPanel');
        console.log('4. Try running this from your server directly');
    }
}

main().catch(console.error);